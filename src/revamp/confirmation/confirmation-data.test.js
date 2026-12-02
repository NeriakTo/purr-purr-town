import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { DEMO_SCOPE, seedDemoClass, studentIdOf } from '../testing/demo/demo-class.js'
import { proposalRow, taskId, taskRows } from '../../../e2e/confirmation-fixture.js'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { createOperation } from '../ops/index.js'
import { listNeedsAttention, listOperations, openQueueDatabase, requestResult,
  runStorageTransaction, saveNeedsAttention } from '../storage/queue-storage.js'
import { acknowledgeConfirmation, readConfirmation, saveConfirmation } from './confirmation-data.js'

const scope = DEMO_SCOPE
const task = taskId(1)
const student = studentIdOf(1)
const confirmation = '測試提議'
let db
const rows = values => runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, values))
const read = () => readConfirmation(db, scope)
const queue = () => listOperations(db, scope)

beforeAll(async () => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openQueueDatabase({ factory: indexedDB, name: '測試待確認' })
  await seedDemoClass(db, { now: Date.now() })
  await rows([...taskRows(1), proposalRow(confirmation, task, student)])
})

afterAll(() => {
  db?.close()
  vi.unstubAllGlobals()
})

it('OP-16／17 檢查非空 ID，線上欄位及版本條件維持契約', async () => {
  const options = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }
  for (const type of ['confirmation.confirm', 'confirmation.reject']) {
    expect(await createOperation(db, scope, type, { confirmation_id: '' }, options))
      .toMatchObject({ kind: 'invalid_input', field: 'confirmation_id' })
  }
  expect(await queue()).toEqual([])
})

it('同一筆並發決定只能保存一次，版本不符時整組回滾', async () => {
  const initial = await read()
  const [shown] = initial.entries
  const action = { kind: 'confirm', entries: [shown] }
  expect(await saveConfirmation(db, scope, action, () => false)).toMatchObject({ kind: 'stale' })
  expect(await queue()).toEqual([])
  const changed = proposalRow(confirmation, task, student, 'pending', 'late')
  await rows([{ ...changed, rev: 2 }])
  expect(await saveConfirmation(db, scope, action, () => true)).toMatchObject({ kind: 'stale' })
  expect(await queue()).toEqual([])
  const refreshed = (await read()).entries[0]
  const freshAction = { kind: 'confirm', entries: [refreshed] }
  const results = await Promise.all([
    saveConfirmation(db, scope, freshAction, () => true),
    saveConfirmation(db, scope, freshAction, () => true),
  ])
  expect(results.map(result => result.kind).sort()).toEqual(['created', 'stale'])
  expect(await queue()).toEqual([expect.objectContaining({ type: 'confirmation.confirm', payload: { confirmation_id: confirmation } })])
  expect((await queue())[0]).not.toHaveProperty('expect')
})

it('讀回直接改記可驗證取代提議，只結畫面已見成員並保留晚到同則紀錄', async () => {
  const student_id = studentIdOf(2)
  const pair = { task_id: task, student_id }
  const source = { id: '測試來源', ...pair }
  const op_id = '測試改記'
  const operation = { ...scope, op_id, type: 'submission.set_status', payload: { ...pair, status: 'leave' } }
  const details = { reason: 'STALE_STATE', code: 'STALE_STATE', current: { proposal: { confirmation_id: source.id } } }
  const attention = () => listNeedsAttention(db, scope)
  const capture = () => readConfirmation(db, scope, true, source)
  const terminal = proposalRow(source.id, task, student_id, 'superseded')
  terminal.value.processed_op_id = op_id
  await rows([terminal])
  await saveNeedsAttention(db, scope, { ...operation, op_id: '測試拒收01', client_seq: 2 }, details)
  const [displayed] = await attention()
  expect((await capture()).resolution).toBeFalsy()
  await runStorageTransaction(db, ['readOperations'], 'readwrite', tx =>
    requestResult(tx.objectStore('readOperations').put({ ...operation, class_seq: 3 })))
  const { resolution } = await capture()
  expect(resolution).toEqual({ status: 'superseded', mark: 'leave', opId: op_id })
  await saveNeedsAttention(db, scope, { ...operation, op_id: '測試拒收02', client_seq: 4 }, details)
  expect(await acknowledgeConfirmation(db, scope, source, [displayed], resolution, () => true))
    .toMatchObject({ kind: 'acknowledged', count: 1 })
  expect((await attention()).map(record => record.op_id)).toEqual(['測試拒收02'])
})
