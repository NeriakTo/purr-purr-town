import { expect, test } from 'vitest'
import { summarizeDutyPayReceipt } from './board-pay-receipt.js'

const date = '2026-11-15'
const scope = { accountId: '測試帳號', classId: '測試班' }
const op = { ...scope, op_id: '新操作', type: 'duty.pay', payload: { date } }
const result = {
  noop: false, transactions: ['實發交易'],
  paid: [{ date, student_id: '甲', transaction_id: '實發交易', amount: 83 }],
  skipped: [{ date, student_id: '乙', reason: 'already_paid' }, { date, student_id: '丙', reason: 'legacy_period' }],
}
const receipt = { ...scope, op_id: op.op_id, type: op.type, result }

test('當次收據按實發、領過及歷史跳過計數，辨認純跳過與空成立', () => {
  expect(summarizeDutyPayReceipt(scope, date, op, receipt)).toEqual({ paid: 1, alreadyPaid: 1, legacy: 1 })
  expect(summarizeDutyPayReceipt(scope, date, op, {
    ...receipt, result: { ...result, noop: true, paid: [], transactions: [] },
  })).toEqual({ paid: 0, alreadyPaid: 1, legacy: 1 })
  expect(summarizeDutyPayReceipt(scope, date, op, {
    ...receipt, result: { ...result, noop: true, paid: [], skipped: [], transactions: [] },
  })).toEqual({ paid: 0, alreadyPaid: 0, legacy: 0 })
})

test('原操作必須是本帳班、本日且同類、同編號，晚到的舊操作不能蓋過新操作', () => {
  for (const patch of [
    { accountId: '其他帳號' }, { classId: '其他班' }, { op_id: '舊操作' }, { type: 'duty.set' },
  ]) expect(summarizeDutyPayReceipt(scope, date, op, { ...receipt, ...patch })).toBeUndefined()
  expect(summarizeDutyPayReceipt(scope, '2026-11-18', op, receipt)).toBeUndefined()
  expect(summarizeDutyPayReceipt(scope, '2026-11-18', op, {
    ...receipt, result: { ...result, noop: true, paid: [], skipped: [], transactions: [] },
  })).toBeUndefined()
  expect(summarizeDutyPayReceipt(scope, date, { ...op, accountId: '其他帳號' }, receipt)).toBeUndefined()
})

test('他日項目、無交易的金額與未知理由不能湊成當次結果', () => {
  for (const patch of [
    { paid: [{ ...result.paid[0], date: '2026-11-14' }] },
    { paid: [{ ...result.paid[0], transaction_id: '未列交易' }] },
    { skipped: [{ ...result.skipped[1], reason: '未知' }] },
    { skipped: [{ ...result.skipped[1], date: '2026-11-14' }] },
  ]) expect(summarizeDutyPayReceipt(scope, date, op, { ...receipt, result: { ...result, ...patch } })).toBeUndefined()
})
