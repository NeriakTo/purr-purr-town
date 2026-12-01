import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, it } from 'vitest'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import { openQueueDatabase, runStorageTransaction, saveLocalLogin } from '../storage/queue-storage.js'
import { createOperationBatch, definitions, projectors } from './index.js'
import { canUndoOperationType } from './undo.js'
import { InvalidOperationInput } from './validation.js'

const type = 'legacy_effect.resolve'
const key = { task_id: 'task', student_id: 'student' }
const input = { ...key, effect_id: 'effect', status: 'missing' }
const prepare = values => definitions.find(definition => definition.type === type).prepare({ ...input, ...values })

it.each([
  [{ resolution: 'none' }, { resolution: 'none' }],
  [{ resolution: 'link', transaction_id: 'root' }, { resolution: 'link', transaction_id: 'root' }],
  [{ status: 'makeup', resolution: 'link', transaction_id: 'root', event: 'submission.late' },
    { resolution: 'link', transaction_id: 'root', event: 'submission.late' }],
  [{ status: 'makeup', resolution: 'none' }, { resolution: 'none' }],
])('合法裁決 %j 只送契約欄位，以繳交列做自動版本', (values, payload) => {
  const target = { entity: 'submission', key }
  expect(prepare(values)).toEqual({ payload: { effect_id: 'effect', ...payload }, expect: 'auto',
    targets: [target], expectTarget: target })
})

it.each([
  { task_id: '' }, { student_id: '' }, { effect_id: '' }, { resolution: 'other' },
  { transaction_id: 'root' }, { event: 'submission.missing' }, { resolution: 'link' },
  { resolution: 'link', transaction_id: 'root', event: 'submission.missing' },
  { resolution: 'link', transaction_id: 'root', status: 'makeup' },
  { resolution: 'link', transaction_id: 'root', status: 'makeup', event: 'other' },
  { resolution: 'link', transaction_id: 'root', status: 'on_time' },
])('無效裁決 %j 不可備送', values => {
  expect(() => prepare({ resolution: 'none', ...values })).toThrow(InvalidOperationInput)
})

it('自動註冊後先裁決再改狀態，同批相鄰，裁決不投影且不可復原', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  const scope = { accountId: 'account', classId: 'class' }
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
      applyReadRowsInTransaction(tx, scope, [{ entity: 'submission', key, rev: 4, value: { status: 'missing' } }]))
    const result = await createOperationBatch(db, scope, [
      { type, input: { ...input, resolution: 'none' } },
      { type: 'submission.set_status', input: { ...key, status: 'on_time' } },
    ], { now: Date.now, randomUUID: () => crypto.randomUUID() })
    expect(result.kind).toBe('created')
    const [resolve, status] = result.operations
    expect(resolve.expect).toEqual({ rev: 4 })
    expect(status.expect).toEqual({ after_op: resolve.op_id })
    expect(status.client_seq).toBe(resolve.client_seq + 1)
    const { bodies } = splitSubmitBatches({ classId: scope.classId, operations: result.operations })
    expect(bodies.map(JSON.parse)).toEqual([expect.objectContaining({ batch_id: result.batchId,
      ops: [expect.objectContaining({ payload: { effect_id: 'effect', resolution: 'none' } }),
        expect.objectContaining({ expect: { after_op: resolve.op_id } })] })])
    const projected = await readProjectedRows(db, scope, projectors)
    expect(projected.rows.find(row => row.entity === 'submission').pendingOperations.map(op => op.op_id)).toEqual([status.op_id])
    expect(canUndoOperationType(type)).toBe(false)
  } finally {
    db.close()
  }
})
