import { expect, it } from 'vitest'
import { cleanSpreadsheetFilename } from '../export/spreadsheet.js'
import { overviewVersion, planStatus } from './task-overview-model.js'
import { summarizeOperation, summarizeStatusResult } from './task-overview-write.js'

it('讀列未知不冒充缺列，確認版與待送尾端使用各自的版本', () => {
  expect(overviewVersion(undefined, false)).toBeNull()
  expect(overviewVersion(undefined, true)).toEqual({ rev: 0 })
  expect(overviewVersion({ rev: 7 }, true)).toEqual({ rev: 7 })
  expect(overviewVersion({ rev: 7, incomplete: true }, true)).toBeNull()
  expect(overviewVersion({ rev: 7, pendingOperations: [{ op_id: 'first' }, { op_id: 'last' }] }, true))
    .toEqual({ after_op: 'last' })
  expect(overviewVersion({ rev: 7, pendingOperations: [{ op_id: 'last', status: 'cancelling' }] }, true)).toBeNull()
})

it('混合舊扣分與可改列，補交放行，取消中的列不可選', () => {
  const first = { id: 'one', version: { rev: 1 }, restricted: true }
  const second = { id: 'two', version: { rev: 0 } }
  const third = { id: 'three', version: null }
  const card = { id: 'task', people: [first, second, third] }
  const people = [first, second, third]
  expect(planStatus(card, people, 'missing')).toMatchObject({ allowed: [second], restricted: [first], unavailable: [third] })
  expect(planStatus(card, people, 'makeup')).toMatchObject({ allowed: [first, second], restricted: [], unavailable: [third] })
})

it('結果只計真成立，排除無異動與放棄；實退金額由收據交易取得', () => {
  const statuses = [
    { kind: 'committed', receipt: { result: { noop: false } } },
    { kind: 'committed', receipt: { result: { noop: true } } },
    { kind: 'pending' }, { kind: 'rejected' }, { kind: 'cancelled' },
  ]
  expect(summarizeStatusResult(statuses)).toMatchObject({ committed: 1, pending: 1, rejected: 1 })
  expect(summarizeOperation({ status: 'committed', result: { noop: false, transactions: ['測試交易'] } }, [])).toMatchObject({
    kind: 'committed', amount: null,
  })
  expect(summarizeOperation({ status: 'committed', result: { noop: false, transactions: ['測試交易'] } },
    [{ transaction_id: '測試交易', amount: 30 }, { transaction_id: '其他交易', amount: 90 }])).toMatchObject({
    kind: 'committed', amount: 30,
  })
})

it('下載檔名清除控制字元與路徑分隔，保留副檔名及長名尾端', () => {
  const filename = cleanSpreadsheetFilename('測試' + String.fromCharCode(0, 31) + '/\\' + '測'.repeat(255) + '-2026-11-30.xlsx')
  expect([...filename].every(char => char.codePointAt(0) >= 32 && char !== '/' && char !== '\\')).toBe(true)
  expect(new TextEncoder().encode(filename).length).toBeLessThanOrEqual(240)
  expect(filename).toMatch(/2026-11-30\.xlsx$/)
})
