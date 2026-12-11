import { expect, test } from 'vitest'
import { actionLabel } from './agent-history-model.js'

test('管理動作使用產品名稱且規則金額留在前後值', () => {
  const records = [
    { type: 'setting.set', setting: { key: 'schoolCommentClass' } },
    { type: 'rule.save', amount: 3, changes: [{ field: 'amount', before: 1, after: 3 }] },
    { type: 'rule.save', amount: 3, changes: [{ field: 'amount', after: 3 }] },
  ]
  expect(records.map(record => actionLabel(record))).toEqual(['改年級和班序', '改規則', '新增規則'])
})
