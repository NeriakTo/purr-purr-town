import { expect, it } from 'vitest'
import { passbookModel, passbookPeriod } from './passbook-model.js'

it.each([
  { corrections: [], latest: 'new-root', balance: 25 },
  {
    corrections: [{ transaction_id: 'old-correction', class_seq: 3, amount: -4, kind: 'correction', root_transaction_id: 'old-root' }],
    latest: 'old-correction', balance: 21,
  },
])('最新入帳 $latest 的結餘等於目前帳戶餘額，即使是舊根的更正子列', ({ corrections, latest, balance }) => {
  const student_id = 'student-a'
  const transactions = [
    ...corrections,
    { transaction_id: 'old-root', class_seq: 1, amount: 20, kind: 'adjust' },
    { transaction_id: 'new-root', class_seq: 2, amount: 5, kind: 'adjust' },
  ].map(row => ({
    ...row, student_id, earned_delta: row.amount, op_id: row.transaction_id,
    occurred_at: '2026-11-15T01:00:00Z',
  }))
  const model = { balance, current: [], history: [] }
  const book = passbookModel({ confirmed: [], transactions, operations: [], queue: [], state: {} }, student_id, model)
  expect(book.balances.entries().next().value).toEqual([latest, model.balance])
  const groups = passbookPeriod(book, 'all').groups
  expect(groups[0].root.transaction_id).toBe('new-root')
  expect(book.balances.get('new-root')).toBe(25)
  expect(groups[1].entries.map(row => row.transaction_id)).toEqual(['old-root', ...corrections.map(row => row.transaction_id)])
})
