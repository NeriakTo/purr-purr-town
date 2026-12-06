import { expect, it } from 'vitest'
import { requestResult, runStorageTransaction } from '../storage/queue-storage.js'
import { scope, setupQueue } from './ledger-test-support.js'
import { agentUndoOptions } from './undo.definitions.js'
import * as undo from './undo.js'

const queue = setupQueue()
const batch = {
  batch_id: '合成批次', op_count: 3, effective_at: '2026-12-06T04:00:00Z', undone: false,
  members: [
    { op_id: '合成點收', basis_rev: 2, can_undo: true },
    { op_id: '合成加分', can_undo: false },
  ],
}

function storeBatch(value) {
  return runStorageTransaction(queue.db, 'derivedState', 'readwrite', tx =>
    requestResult(tx.objectStore('derivedState').put({ ...scope, agent_batches: [value] })))
}

const create = value => undo.createBatchUndoOperation(queue.db, scope, value, {
  ...queue.options, isConnectionReady: () => true,
})

it('整批撤銷以後端成立數送出，且同批待送時只建一筆', async () => {
  await storeBatch(batch)
  const result = await create(batch)
  expect(result).toMatchObject({
    kind: 'created',
    operation: { type: 'batch.undo', payload: { batch_id: batch.batch_id, expect_op_count: 3 } },
  })
  expect(await create(batch)).toMatchObject({ kind: 'undo_pending' })
  expect(await queue.list()).toHaveLength(1)
})

it.each([
  ['成立數', { ...batch, op_count: 4 }],
  ['繳交基準', { ...batch, members: [{ ...batch.members[0], basis_rev: 3 }, batch.members[1]] }],
])('%s變更時保留待送清單，刷新後才用新基準建立', async (_label, fresh) => {
  await storeBatch(fresh)
  expect(await create(batch)).toEqual({ kind: 'agent_batch_stale' })
  expect(await queue.list()).toEqual([])
  expect(await create(fresh)).toMatchObject({
    kind: 'created', operation: { payload: { expect_op_count: fresh.op_count } },
  })
})

it('成立數須在一到五十的範圍內', async () => {
  for (const op_count of [0, 51, 1.5]) {
    expect(await create({ ...batch, op_count })).toMatchObject({ kind: 'invalid_input', field: 'expect_op_count' })
  }
  expect(await queue.list()).toEqual([])
})

it('小野撤銷選項可省略，建立操作仍須提供時鐘、編號及整批連線', async () => {
  await storeBatch(batch)
  const [member] = batch.members
  const defaults = agentUndoOptions(batch, undefined, member)
  expect(defaults.extraStores).toEqual(['derivedState'])
  expect(await undo.createBatchUndoOperation(queue.db, scope, batch)).toMatchObject({
    kind: 'invalid_input', field: 'options',
  })
  expect(await undo.createBatchUndoOperation(queue.db, scope, batch, {
    ...queue.options, isConnectionReady: () => false,
  })).toEqual({ kind: 'connection_required' })
  const result = await undo.createUndoOperation(queue.db, scope, {
    op_id: member.op_id, type: 'submission.set_status',
  }, { ...queue.options, ...defaults }, { status: 'committed', changes: [] })
  expect(result).toMatchObject({
    kind: 'created', operation: { type: 'op.undo', payload: { target_op_id: member.op_id } },
  })
  expect(await queue.list()).toHaveLength(1)
})
