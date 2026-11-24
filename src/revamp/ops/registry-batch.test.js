import { expect, it } from 'vitest'
import { splitSubmitBatches } from '../net/batches.js'
import {
  deleteLocalLogin, listOperations, listOperationsInTransaction, resolveExpect, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { setupQueue, scope } from './ledger-test-support.js'
import { buildCreateOperationBatch, createOperationBatch, describeTargets } from './index.js'

const queue = setupQueue()
const submitType = 'submission.set_status'
const otherScope = { ...scope, classId: '測試另一班' }
const submit = (number, status = 'on_time') => ({
  type: submitType, input: { task_id: '測試作業', student_id: `測試學生${number}`, status },
})
const group = Array.from({ length: 3 }, (_, index) => submit(index + 1))
const target = ({ input: { task_id, student_id } }) => ({ entity: 'submission', key: { task_id, student_id } })
const confirmed = item => ({ ...target(item), rev: 2, value: { status: 'pending', assignment_active: true } })
const batch = (items = group, options = queue.options) => createOperationBatch(queue.db, scope, items, options)
const single = (item = group[0]) => queue.create(item.type, item.input)
const version = item => resolveExpect(queue.db, scope, target(item))
const undo = (opId, targets = []) => ({ type: 'op.undo', input: { target_op_id: opId, targets } })
const simple = {
  type: 'test.batch',
  prepare: input => ({ payload: input, classId: input.classId }),
  describeTargets: async ({ payload }) => ({ targets: [target({ input: payload })] }),
}
const synthetic = (definition, items) =>
  buildCreateOperationBatch([definition])(queue.db, scope, items, queue.options)
const asSynthetic = ({ input }) => ({ type: simple.type, input })

async function expectEmptyQueue() {
  expect(await queue.list()).toEqual([])
  for (const item of group) expect(await version(item)).toEqual({ rev: 0 })
  const next = await single()
  expect(next.operation.client_seq).toBe(1)
}

it('三筆點收依序保存並共用首筆編號', async () => {
  const result = await batch()
  expect(result.kind).toBe('created')
  const { operations, batchId } = result
  expect(await queue.list()).toEqual(operations)
  expect(operations.map(({ payload }) => payload)).toEqual(group.map(({ input }) => input))
  expect(operations.map(({ client_seq }) => client_seq)).toEqual([1, 2, 3])
  expect(batchId).toBe(operations[0].op_id)
  expect(operations.map(({ batch_id }) => batch_id)).toEqual([batchId, batchId, batchId])
})

it('各列分別使用已確認版本、新列版本與待送操作', async () => {
  await queue.seed(confirmed(group[0]))
  const pending = await single(group[2])
  const { operations } = await batch()
  expect(operations.map(({ expect: condition }) => condition)).toEqual([
    { rev: 2 }, { rev: 0 }, { after_op: pending.operation.op_id },
  ])
})

it.each([[3, [3]], [51, [50, 1]]])('%i 筆點收分送時保留歸組編號', async (size, counts) => {
  const result = await batch(Array.from({ length: size }, (_, index) => submit(index + 1)))
  expect(result.kind).toBe('created')
  const { bodies, blocked } = splitSubmitBatches({ classId: scope.classId, operations: result.operations })
  const requests = bodies.map(body => JSON.parse(body))
  expect(blocked).toBeNull()
  expect(requests.map(({ ops }) => ops.length)).toEqual(counts)
  expect(requests.map(({ batch_id }) => batch_id)).toEqual(counts.map(() => result.batchId))
})

it.each([
  [[group[0], group[1], submit(3, '測試無效狀態')], { kind: 'invalid_input', index: 2, field: 'status' }],
  [[group[0], { ...group[1], type: 'test.unknown' }, group[2]], { kind: 'unknown_type', index: 1, type: 'test.unknown' }],
])('輸入錯誤依順序回報且整批未寫入 %#', async (items, problem) => {
  expect(await batch(items)).toMatchObject(problem)
  await expectEmptyQueue()
})

it('第三筆碰到重複編號時回滾前兩筆及排序號和目標關聯', async () => {
  const firstId = queue.options.randomUUID()
  const ids = [firstId, queue.options.randomUUID(), firstId]
  expect(await batch(group, { ...queue.options, randomUUID: () => ids.shift() })).toMatchObject({
    kind: 'storage_error', index: 2, error: expect.objectContaining({ name: 'ConstraintError' }),
  })
  await expectEmptyQueue()
})

it('同批及下一筆單筆操作都接續同列前一筆版本', async () => {
  const { operations } = await batch([group[0], submit(1, 'late')])
  expect(operations[1].expect).toEqual({ after_op: operations[0].op_id })
  const next = await single(group[0])
  expect(next.operation.expect).toEqual({ after_op: operations[1].op_id })
})

it('繳交與手動加扣分共用同一批', async () => {
  const adjustment = { type: 'points.adjust', input: { student_id: '測試學生', amount: 4 } }
  const { batchId, operations } = await batch([group[0], adjustment])
  expect(operations.map(({ type }) => type)).toEqual([submitType, adjustment.type])
  expect(operations.map(({ batch_id }) => batch_id)).toEqual([batchId, batchId])
})

it('一筆操作以空歸組編號保存', async () => {
  const result = await batch([group[0]])
  expect(result).toMatchObject({ kind: 'created', batchId: null, operations: [{ batch_id: null }] })
  expect(await queue.list()).toEqual(result.operations)
})

it.each([
  [false, [scope.classId, otherScope.classId], 'class_mismatch', 1],
  [false, [otherScope.classId, otherScope.classId], 'class_mismatch', 0],
  [true, [scope.classId, otherScope.classId], 'mixed_class', 1],
])('拒絕班級不符或混班的批次 %#', async (assignsClassId, classIds, kind, index) => {
  const items = classIds.map((classId, position) => ({
    type: simple.type, input: { ...group[position].input, classId },
  }))
  expect(await synthetic({ ...simple, assignsClassId }, items)).toMatchObject({ kind, index })
  expect(await listOperations(queue.db, otherScope)).toEqual([])
  await expectEmptyQueue()
})

it.each([
  ['shop.purchase', { student_id: '測試學生', product_id: '測試商品', expect_price_points: 200 }],
  ['class.create', { name: '測試新班', teacher_name: '', alias: '', school_year: '115', student_count: 2 }],
])('批次拒絕不支援的 %s', async (type, input) => {
  expect(await batch([group[0], { type, input }])).toEqual({ kind: 'unsupported_in_batch', index: 1, type })
  await expectEmptyQueue()
})

it('交易內依序檢查全部項目，第三筆拒絕時仍無同批寫入', async () => {
  const inspected = []
  const definition = {
    ...simple,
    checkInTransaction: async (tx, context, { student_id }) => {
      inspected.push([student_id, (await listOperationsInTransaction(tx, context)).length])
      if (student_id === group[2].input.student_id) return { kind: 'test_blocked', detail: '測試拒絕' }
    },
  }
  const result = await synthetic(definition, group.map(asSynthetic))
  expect(result).toEqual({ kind: 'test_blocked', detail: '測試拒絕', index: 2 })
  expect(inspected).toEqual(group.map(({ input }) => [input.student_id, 0]))
  await expectEmptyQueue()
})

it('第二筆內容過大時回報位置且整批未寫入', async () => {
  const items = [group[0], { ...group[1], input: { ...group[1].input, task_id: '測'.repeat(25000) } }, group[2]]
  expect(await batch(items)).toEqual({ kind: 'payload_too_large', index: 1 })
  await expectEmptyQueue()
})

it.each([
  ['LOGIN_REQUIRED', db => deleteLocalLogin(db)],
  ['ACCOUNT_MISMATCH', db => saveLocalLogin(db, { accountId: '測試其他帳號' })],
  ['CLASS_NOT_CREATED', db => saveClassState(db, scope, { notCreated: true })],
])('存放層拒絕 %s 時無批次寫入', async (code, arrange) => {
  await arrange(queue.db)
  expect(await batch()).toMatchObject({ kind: 'storage_error', code })
  expect(await queue.list()).toEqual([])
})

it.each([
  [[], {}],
  [null, {}],
  [[group[0], { input: {} }], { index: 1 }],
])('拒絕不合格的批次容器或項目 %#', async (items, location) => {
  expect(await batch(items)).toMatchObject({ kind: 'invalid_input', field: 'items', ...location })
  await expectEmptyQueue()
})

it('已結清繳交可一次復原，後續繳交接續自己的復原版本', async () => {
  await queue.seed(...group.map(confirmed))
  const items = group.map(({ type, input }, index) =>
    undo(`測試原操作${index}`, describeTargets({ type, payload: input }).targets))
  const { operations, batchId } = await batch(items)
  expect(await queue.list()).toEqual(operations)
  expect(operations.map(({ batch_id }) => batch_id)).toEqual([batchId, batchId, batchId])
  expect(operations.map(({ payload }) => payload.target_op_id)).toEqual(items.map(({ input }) => input.target_op_id))
  const next = await single(group[1])
  expect(next.operation.expect).toEqual({ after_op: operations[1].op_id })
})

it('第二筆復原原操作編號不合格時整批不存', async () => {
  expect(await batch([undo('測試原操作甲'), undo(''), undo('測試原操作丙')])).toMatchObject({
    kind: 'invalid_input', field: 'target_op_id', index: 1,
  })
  await expectEmptyQueue()
})

it('第二筆復原的原操作還在待送時只留下原操作', async () => {
  const { operation } = await single(group[1])
  expect(await batch([undo('測試原操作甲'), undo(operation.op_id), undo('測試原操作丙')])).toEqual({
    kind: 'undo_target_pending', op_id: operation.op_id, index: 1,
  })
  expect(await queue.list()).toEqual([operation])
})
