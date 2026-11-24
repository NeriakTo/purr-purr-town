import { expect, it, vi } from 'vitest'
import { getDraft, resolveExpect, saveDraftInTransaction, StorageError } from '../storage/queue-storage.js'
import { setupQueue, scope } from './ledger-test-support.js'
import { createOperationBatch } from './index.js'
import { createUndoOperations } from './undo.js'

const queue = setupQueue()
const type = 'submission.set_status'
const rows = Array.from({ length: 3 }, (_, index) => ({
  entity: 'submission',
  key: { task_id: '測試作業', student_id: `測試學生${index + 1}` },
  rev: 2,
  value: { status: 'late', assignment_active: true },
}))
const items = rows.map(({ key }) => ({ type, input: { ...key, status: 'on_time' } }))
const batch = options => createOperationBatch(queue.db, scope, items, { ...queue.options, ...options })
const draftId = '測試草稿'
const draft = { finished: true }
const version = row => resolveExpect(queue.db, scope, row)

it('交易掛鉤一次收到整批操作並一起保存草稿', async () => {
  const afterCreateInTransaction = vi.fn((tx, context) => saveDraftInTransaction(tx, context, draftId, draft))
  const result = await batch({ extraStores: ['checkInDrafts'], afterCreateInTransaction })
  expect(result.kind).toBe('created')
  expect(afterCreateInTransaction).toHaveBeenCalledTimes(1)
  expect(afterCreateInTransaction).toHaveBeenCalledWith(expect.anything(), scope, result.operations)
  expect(await getDraft(queue.db, scope, draftId)).toEqual(draft)
  expect(await queue.list()).toEqual(result.operations)
})

it('掛鉤寫完草稿再丟錯時整批操作及草稿一起回滾', async () => {
  const problem = new StorageError('TEST_FAILURE', '測試儲存失敗')
  const result = await batch({
    extraStores: ['checkInDrafts'],
    afterCreateInTransaction: async (tx, context) => {
      await saveDraftInTransaction(tx, context, draftId, draft)
      throw problem
    },
  })
  expect(result).toEqual({ kind: 'storage_error', code: problem.code, error: problem })
  expect(await queue.list()).toEqual([])
  expect(await getDraft(queue.db, scope, draftId)).toBeUndefined()
  for (const row of rows) expect(await version(row)).toEqual({ rev: 0 })
  expect((await queue.create(type, items[0].input)).operation.client_seq).toBe(1)
})

const originals = rows.map((row, index) => ({
  originalOperation: { type, op_id: `測試原操作${index}`, payload: row.key },
  originalReceipt: { status: 'committed', changes: [{ ...row, prev_rev: row.rev - 1 }] },
}))
const undoBatch = entries => createUndoOperations(queue.db, scope, entries, queue.options)

it('批次復原各用自己的收據目標，無變更項目不建立關聯', async () => {
  await queue.seed(...rows)
  const entries = [
    { ...originals[0], originalOperation: { ...originals[0].originalOperation, payload: rows[2].key } },
    { ...originals[1], originalReceipt: { status: 'committed', result: { noop: true } } },
    {
      ...originals[2],
      originalReceipt: {
        changes: [...originals[2].originalReceipt.changes, { ...rows[1], prev_rev: rows[1].rev }],
      },
    },
  ]
  const result = await undoBatch(entries)
  expect(result.kind).toBe('created')
  const { operations, batchId } = result
  expect(await queue.list()).toEqual(operations)
  expect(operations.map(({ batch_id }) => batch_id)).toEqual([batchId, batchId, batchId])
  expect(operations.map(({ payload }) => payload.target_op_id))
    .toEqual(entries.map(({ originalOperation }) => originalOperation.op_id))
  expect(await version(rows[0])).toEqual({ after_op: operations[0].op_id })
  expect(await version(rows[1])).toEqual({ rev: rows[1].rev })
  expect(await version(rows[2])).toEqual({ after_op: operations[2].op_id })
})

it('批次復原沒有收據時以原操作描述目標列', async () => {
  const result = await undoBatch(originals.map(({ originalOperation }) => ({ originalOperation })))
  expect(result.kind).toBe('created')
  for (const [index, row] of rows.entries()) {
    expect(await version(row)).toEqual({ after_op: result.operations[index].op_id })
  }
})

it.each([
  ['第三筆種類不支援', 2, { originalOperation: { type: 'class.create' } }, { kind: 'undo_type_unsupported', type: 'class.create' }],
  ['第二筆收據格式不合法', 1, { originalReceipt: { changes: null } }, { kind: 'invalid_input', field: 'originalReceipt' }],
  ['第一筆確認提議無收據', 0, {
    originalOperation: { type: 'confirmation.confirm', op_id: '測試確認操作' },
    originalReceipt: undefined,
  }, { kind: 'undo_targets_unknown', type: 'confirmation.confirm' }],
])('批次復原遇到%s時整批未寫入', async (_label, index, override, failure) => {
  const entries = originals.map((entry, position) => position === index ? { ...entry, ...override } : entry)
  expect(await undoBatch(entries)).toMatchObject({ ...failure, index })
  expect(await queue.list()).toEqual([])
  for (const row of rows) expect(await version(row)).toEqual({ rev: 0 })
})
