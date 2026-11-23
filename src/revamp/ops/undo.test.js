import { expect, it } from 'vitest'
import { createOperations, resolveExpect } from '../storage/queue-storage.js'
import { account, scope, setupQueue, student_id } from './ledger-test-support.js'
import { canUndoOperationType, createUndoOperation } from './undo.js'
import { pendingUndos } from './ledger-state.js'

const queue = setupQueue()
const submission = {
  entity: 'submission', key: { task_id: '測試作業', student_id },
  rev: 3, value: { status: 'on_time', assignment_active: true },
}
const original = { op_id: '原繳交操作', type: 'submission.set_status', payload: submission.key }
const undo = target => createUndoOperation(queue.db, scope, target, queue.options)

it('復原繳交保存操作編號，下一筆繳交接續復原的版本', async () => {
  await queue.seed(submission)
  const result = await undo(original)
  expect(result.kind).toBe('created')
  expect(result.operation.payload).toEqual({ target_op_id: original.op_id })
  const next = await queue.create('submission.set_status', { ...submission.key, status: 'late' })
  expect(next.kind).toBe('created')
  expect(next.operation.expect).toEqual({ after_op: result.operation.op_id })
})

const confirmation = {
  op_id: '原確認操作', type: 'confirmation.confirm', payload: { confirmation_id: '測試提議' },
}
const submissionChange = {
  ...submission, prev_rev: 2, prev_value: { status: 'pending', assignment_active: true },
  last_op_id: confirmation.op_id,
}

it('從確認提議收據找到繳交列，下一筆改狀態接續復原的版本', async () => {
  await queue.seed(submission)
  const receipt = { changes: [submissionChange], result: { noop: false } }
  const result = await createUndoOperation(queue.db, scope, confirmation, queue.options, receipt)
  expect(result.kind).toBe('created')
  expect(await resolveExpect(queue.db, scope, submission)).toEqual({ after_op: result.operation.op_id })
  const next = await queue.create('submission.set_status', { ...submission.key, status: 'late' })
  expect(next.kind).toBe('created')
  expect(next.operation.expect).toEqual({ after_op: result.operation.op_id })
})

it.each([
  ['原操作為同值提交', { changes: [{ ...submissionChange, prev_rev: submission.rev }], result: { noop: true } }],
  ['收據變更清單為空', { changes: [], result: { noop: false } }],
])('%s時復原不占用繳交列，改狀態沿用目前版本', async (_label, receipt) => {
  await queue.seed(submission)
  const result = await createUndoOperation(queue.db, scope, original, queue.options, receipt)
  expect(result.kind).toBe('created')
  expect(await resolveExpect(queue.db, scope, submission)).toEqual({ rev: submission.rev })
  const next = await queue.create('submission.set_status', { ...submission.key, status: 'late' })
  expect(next.kind).toBe('created')
  expect(next.operation.expect).toEqual({ rev: submission.rev })
})

it('確認提議缺少原收據時拒絕復原，待送清單維持空白', async () => {
  expect(await undo(confirmation)).toEqual({ kind: 'undo_targets_unknown', type: confirmation.type })
  expect(await queue.list()).toEqual([])
})

it.each([
  ['查不到原操作', { op_id: original.op_id, status: 'unknown' }],
  ['收據是字串', 'invalid'],
  ['收據是 null', null],
  ['收據是陣列', Object.assign([], { changes: [] })],
  ['變更清單是 null', { changes: null }],
  ['變更項目是 null', { changes: [null] }],
  ['收據已遭拒絕', { status: 'rejected', result: { noop: true } }],
  ['已提供的狀態是 undefined', { status: undefined, changes: [] }],
  ['缺少新舊版本', { changes: [{ entity: submission.entity, key: submission.key }] }],
  ['舊版本不是整數', { changes: [{ ...submissionChange, prev_rev: 2.5 }] }],
  ['新版本不是整數', { changes: [{ ...submissionChange, rev: '3' }] }],
  ['變更項目是陣列', { changes: [Object.assign([], submissionChange)] }],
  ['實體不是字串', { changes: [{ ...submissionChange, entity: 1 }] }],
  ['列鍵是陣列', { changes: [{ ...submissionChange, key: [] }] }],
])('%s時回傳收據輸入錯誤，待送清單維持空白', async (_label, receipt) => {
  expect(await createUndoOperation(queue.db, scope, original, queue.options, receipt)).toEqual({
    kind: 'invalid_input', field: 'originalReceipt', message: expect.stringMatching(/\p{Script=Han}/u),
  })
  expect(await queue.list()).toEqual([])
})

it('已提交的同值收據缺少變更清單時，仍可建立不占用繳交列的復原', async () => {
  await queue.seed(submission)
  const receipt = { status: 'committed', result: { noop: true } }
  const result = await createUndoOperation(queue.db, scope, original, queue.options, receipt)
  expect(result.kind).toBe('created')
  expect(await resolveExpect(queue.db, scope, submission)).toEqual({ rev: submission.rev })
})

it('原操作為 null 時回傳輸入錯誤，不寫入待送清單', async () => {
  expect(await undo(null)).toMatchObject({ kind: 'invalid_input', field: 'originalOperation' })
  expect(await queue.list()).toEqual([])
})

it('復原購買後商品可接續，復原手動加扣分不占用其他列', async () => {
  const product = { entity: 'product', key: { product_id: '測試商品' } }
  const purchase = await undo({
    op_id: '原購買操作', type: 'shop.purchase', payload: { ...product.key, item_id: '測試道具', student_id },
  })
  expect(purchase.kind).toBe('created')
  const points = await undo({ op_id: '原加分操作', type: 'points.adjust', payload: { student_id, amount: 10 } })
  expect(points.kind).toBe('created')
  const [edit] = await createOperations(queue.db, scope, [{
    type: 'shop.update_product', payload: product.key, expect: 'auto', expectTarget: product,
  }], queue.options)
  expect(edit.expect).toEqual({ after_op: purchase.operation.op_id })
  expect(await resolveExpect(queue.db, scope, account)).toEqual({ rev: 0 })
  expect(await resolveExpect(queue.db, scope, submission)).toEqual({ rev: 0 })
})

it('建立時的復原目標蓋過空描述，未給目標時不建立關聯', async () => {
  await queue.seed(submission, account)
  const first = await queue.create('op.undo', { target_op_id: original.op_id })
  expect(first.kind).toBe('created')
  expect(await resolveExpect(queue.db, scope, submission)).toEqual({ rev: 3 })
  expect(await resolveExpect(queue.db, scope, account)).toEqual({ rev: 2 })
  const targets = [submission, account].map(({ entity, key }) => ({ entity, key }))
  const second = await queue.create('op.undo', { target_op_id: '另一筆原操作', targets })
  expect(second.kind).toBe('created')
  expect(second.operation).not.toHaveProperty('targets')
  for (const target of targets) {
    expect(await resolveExpect(queue.db, scope, target)).toEqual({ after_op: second.operation.op_id })
  }
})

it.each([
  null, {}, [{ key: submission.key }], [{ entity: 'submission', key: [] }],
  [{ entity: 'submission', key: { student_id: undefined } }],
])('拒絕形狀無效的復原目標 %#', async targets => {
  expect(await queue.create('op.undo', { target_op_id: original.op_id, targets }))
    .toMatchObject({ kind: 'invalid_input', field: 'targets' })
  expect(await queue.list()).toEqual([])
})

it('拒絕不支援種類、未結清原操作與重複的待送復原', async () => {
  expect(await undo({ ...original, type: 'task.create' })).toEqual({ kind: 'undo_type_unsupported', type: 'task.create' })
  expect(await queue.list()).toEqual([])
  const { operation } = await queue.create('submission.set_status', { ...submission.key, status: 'late' })
  expect(await undo(operation)).toEqual({ kind: 'undo_target_pending', op_id: operation.op_id })
  expect(await queue.list()).toEqual([operation])
  const { operation: pending } = await undo(original)
  expect(await undo(original)).toEqual({ kind: 'undo_pending', op_id: pending.op_id })
  expect(await queue.list()).toEqual([operation, pending])
})

it('復原入口依後端的可復原種類判定', () => {
  for (const type of [
    'points.adjust', 'points.apply_rule', 'submission.set_status', 'tx.correct', 'shop.purchase', 'inventory.use',
    'correction.require', 'correction.mark_returned', 'correction.confirm', 'correction.redo', 'correction.cancel',
    'payroll.run', 'duty.pay', 'confirmation.confirm',
  ]) {
    expect(canUndoOperationType(type), type).toBe(true)
  }
  for (const type of ['tx.reverse', 'op.undo', 'task.create']) {
    expect(canUndoOperationType(type), type).toBe(false)
  }
})

it('復原等待收據，待送索引只列有復原的原操作', async () => {
  await queue.seed(submission, account)
  const result = await undo(original)
  expect(result.kind).toBe('created')
  const projected = await queue.project()
  expect(projected.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ ...submission, pendingOperations: [] }),
    expect.objectContaining({ ...account, pendingOperations: [] }),
  ]))
  expect(projected.unprojectedOperations).toEqual([{ op_id: result.operation.op_id, status: 'queued' }])
  const operations = await queue.list()
  expect(pendingUndos([...operations, { type: original.type, payload: { target_op_id: '其他操作' } }]))
    .toEqual(new Map([[original.op_id, result.operation]]))
  expect(pendingUndos([])).toEqual(new Map())
})

it('兩次同時建立對同一筆操作的復原，只有一筆寫入', async () => {
  const results = await Promise.all([undo(original), undo(original)])
  expect(results.map(result => result.kind).sort()).toEqual(['created', 'undo_pending'])
  expect(await queue.list()).toHaveLength(1)
})
