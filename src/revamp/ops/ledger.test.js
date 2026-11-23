import { expect, it } from 'vitest'
import { splitSubmitBatches } from '../net/batches.js'
import {
  createOperations, deleteLocalLogin, removeOperation, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { describeTargets, projectors } from './index.js'
import { account, scope, setupQueue, student_id } from './ledger-test-support.js'

const rule = {
  entity: 'rule', key: { rule_id: '測試規則' }, rev: 3,
  value: { kind: 'manual', disabled: false, amount: -3 },
}
const apply = { student_id, ...rule.key, rule_version: 3 }
const reverse = { transaction_id: '測試根交易', expect_effective_amount: 10 }
const correct = { ...reverse, new_amount: 7 }
const undo = { target_op_id: '測試原操作' }
const queue = setupQueue()
const marker = operation => ({ op_id: operation.op_id, status: 'queued' })
const accountRow = ({ rows }) => rows.find(row => row.entity === 'account')

it.each([
  ['points.apply_rule', apply, apply],
  ['tx.correct', correct, correct],
  ['tx.correct', { ...correct, reason: '　 \t' }, correct],
  ['tx.correct', { ...correct, reason: '測試理由' }, { ...correct, reason: '測試理由' }],
  ['tx.reverse', reverse, reverse],
  ['op.undo', undo, undo],
])('%s 只保存及送出允許的內容欄位，並省略版本條件', async (type, input, payload) => {
  await queue.seed(rule)
  expect(await queue.create(type, { ...input, unused: true })).toMatchObject({ kind: 'created' })
  const [operation] = await queue.list()
  expect(operation.type).toBe(type)
  expect(operation.payload).toEqual(payload)
  expect(operation).not.toHaveProperty('expect')
  const { bodies } = splitSubmitBatches({ classId: scope.classId, operations: [operation] })
  const [sent] = JSON.parse(bodies[0]).ops
  expect(sent.payload).toEqual(payload)
  expect(sent).not.toHaveProperty('expect')
  expect(await describeTargets(operation)).toEqual({ targets: [] })
})

it.each([
  ['缺少規則', null, apply, { kind: 'rule_missing' }],
  ['版本過時', rule, { ...apply, rule_version: 2 }, { kind: 'rule_version_changed', rev: 3, amount: -3 }],
  ['事件規則', { ...rule, value: { ...rule.value, kind: 'event' } }, apply, { kind: 'rule_not_manual' }],
  ['已停用', { ...rule, value: { ...rule.value, disabled: true } }, apply, { kind: 'rule_disabled' }],
])('套用規則遇到%s時不寫入待送清單', async (_label, row, input, result) => {
  if (row) await queue.seed(row)
  expect(await queue.create('points.apply_rule', input)).toEqual(result)
  expect(await queue.list()).toEqual([])
})

it('規則列的值為 null 時拒絕套用，不寫入待送清單', async () => {
  await queue.seed({ ...rule, value: null })
  expect(await queue.create('points.apply_rule', apply)).toEqual({ kind: 'rule_missing' })
  expect(await queue.list()).toEqual([])
})

it('同一規則有未結清的異動時拒絕套用，移出後可建立', async () => {
  await queue.seed(rule)
  const [pending] = await createOperations(queue.db, scope, [{
    type: 'rule.update', payload: rule.key, targets: [{ entity: rule.entity, key: rule.key }],
  }], queue.options)
  expect(await queue.create('points.apply_rule', apply)).toEqual({ kind: 'rule_pending', op_id: pending.op_id })
  expect(await queue.list()).toEqual([pending])
  await removeOperation(queue.db, scope, pending.op_id)
  expect(await queue.create('points.apply_rule', apply)).toMatchObject({ kind: 'created' })
})

it.each([0, 1.5, '3', 2147483648])('拒絕不合法的規則版本 %s', async rule_version => {
  expect(await queue.create('points.apply_rule', { ...apply, rule_version }))
    .toMatchObject({ kind: 'invalid_input', field: 'rule_version' })
  expect(await queue.list()).toEqual([])
})

it('負金額依序累加到餘額及累計所得並保留待送標記', async () => {
  await queue.seed(rule, account)
  const first = await queue.create('points.apply_rule', apply)
  expect(first.kind).toBe('created')
  expect(accountRow(await queue.project())).toMatchObject({
    value: { balance: 7, total_earned: 17 }, pendingOperations: [marker(first.operation)],
  })
  const second = await queue.create('points.apply_rule', apply)
  expect(second.kind).toBe('created')
  expect(accountRow(await queue.project())).toMatchObject({
    value: { balance: 4, total_earned: 14 }, pendingOperations: [marker(first.operation), marker(second.operation)],
  })
})

it('零元規則仍可保存並留下預估標記', async () => {
  await queue.seed({ ...rule, value: { ...rule.value, amount: 0 } }, account)
  const result = await queue.create('points.apply_rule', apply)
  expect(result.kind).toBe('created')
  expect(accountRow(await queue.project())).toMatchObject({
    value: account.value, pendingOperations: [marker(result.operation)],
  })
})

it('缺少帳戶或規則列時將套用規則列為未預估', async () => {
  await queue.seed(rule)
  const { operation } = await queue.create('points.apply_rule', apply)
  expect((await queue.project()).unprojectedOperations).toEqual([marker(operation)])
  expect(accountRow(await queue.project())).toBeUndefined()
  expect(projectors['points.apply_rule'](operation, entity => entity === 'account' ? account.value : undefined))
    .toBeNull()
})

it.each([
  ['tx.correct', { ...correct, new_amount: 100001 }, 'new_amount'],
  ['tx.correct', { ...correct, new_amount: -100001 }, 'new_amount'],
  ['tx.correct', { ...correct, new_amount: 1.5 }, 'new_amount'],
  ['tx.correct', { ...correct, reason: '字'.repeat(101) }, 'reason'],
  ['tx.correct', { ...correct, expect_effective_amount: '10' }, 'expect_effective_amount'],
  ['tx.reverse', { ...reverse, expect_effective_amount: '10' }, 'expect_effective_amount'],
  ['tx.reverse', { ...reverse, expect_effective_amount: Infinity }, 'expect_effective_amount'],
  ['tx.correct', { ...correct, transaction_id: '' }, 'transaction_id'],
  ['tx.reverse', { ...reverse, transaction_id: '' }, 'transaction_id'],
  ['tx.correct', { ...correct, new_amount: 10 }, 'new_amount'],
  ['tx.correct', { ...correct, new_amount: 10, reason: '　' }, 'new_amount'],
])('%s 拒絕不合法的輸入 %#', async (type, input, field) => {
  expect(await queue.create(type, input)).toMatchObject({ kind: 'invalid_input', field })
  expect(await queue.list()).toEqual([])
})

it('更正可在差額為零時記理由，也接受含小數的原有效金額', async () => {
  expect(await queue.create('tx.correct', { ...correct, new_amount: 10, reason: '測試備註' }))
    .toMatchObject({ kind: 'created', operation: { payload: { new_amount: 10, reason: '測試備註' } } })
  expect(await queue.create('tx.reverse', { transaction_id: '另一筆交易', expect_effective_amount: 1.25 }))
    .toMatchObject({ kind: 'created' })
})

it('待送更正阻擋同根的更正與沖回，移出後可再次建立', async () => {
  const { operation } = await queue.create('tx.correct', correct)
  const result = { kind: 'transaction_pending', op_id: operation.op_id }
  expect(await queue.create('tx.correct', correct)).toEqual(result)
  expect(await queue.create('tx.reverse', reverse)).toEqual(result)
  expect(await queue.list()).toEqual([operation])
  expect(await queue.create('tx.reverse', { ...reverse, transaction_id: '另一筆交易' }))
    .toMatchObject({ kind: 'created' })
  await removeOperation(queue.db, scope, operation.op_id)
  expect(await queue.create('tx.reverse', reverse)).toMatchObject({ kind: 'created' })
})

it('更正與沖回等待收據，帳戶不先變動', async () => {
  await queue.seed(account)
  const correction = await queue.create('tx.correct', correct)
  const reversal = await queue.create('tx.reverse', { ...reverse, transaction_id: '另一筆交易' })
  expect(correction.kind).toBe('created')
  expect(reversal.kind).toBe('created')
  const result = await queue.project()
  expect(accountRow(result)).toMatchObject({ value: account.value, pendingOperations: [] })
  expect(result.unprojectedOperations).toEqual([marker(correction.operation), marker(reversal.operation)])
})

it.each([
  ['points.apply_rule', apply], ['tx.correct', correct], ['tx.reverse', reverse], ['op.undo', undo],
])('%s 沿用登入及班級未建成的保護', async (type, input) => {
  await deleteLocalLogin(queue.db)
  expect(await queue.create(type, input)).toMatchObject({ kind: 'storage_error', code: 'LOGIN_REQUIRED' })
  await saveLocalLogin(queue.db, { accountId: scope.accountId })
  await saveClassState(queue.db, scope, { notCreated: true })
  expect(await queue.create(type, input)).toMatchObject({ kind: 'storage_error', code: 'CLASS_NOT_CREATED' })
  expect(await queue.list()).toEqual([])
})
