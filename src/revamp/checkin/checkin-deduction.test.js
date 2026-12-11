import { expect, it } from 'vitest'
import { checkinDeductionText } from './checkin-model.js'

it.each([
  [3, 1, 5, 35, '星星幣', '預估扣：缺交 3 人 共 30 星星幣、遲交 1 人 共 5 星星幣'],
  [3, 0, 5, 30, undefined, '預估扣：缺交 3 人 共 30 積分'],
  [3, 1, 0, 30, '星星幣', '預估扣：缺交 3 人 共 30 星星幣'],
  [0, 1, 5, 5, '星星幣', '預估扣：遲交 1 人 共 5 星星幣'],
  [3, 1, null, null, '星星幣', null],
  [0, 1, 0, 0, '星星幣', null],
])('按人數、單價和可知總額顯示預估扣分 %#', (missing, late, rate, total, currencyName, expected) => {
  const model = { currencyName, penalty: { amount: 10 }, latePenalty: rate === null ? null : { amount: rate } }
  const plan = { estimatedDeduction: total, marked: new Map([['missing', missing], ['late', late]]) }
  expect(checkinDeductionText(model, plan)).toBe(expected)
})
