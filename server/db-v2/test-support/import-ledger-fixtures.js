import { commentSource } from './import-classroom-fixtures.js'
import { importSource, importStudent } from './import-fixtures.js'

export function ledgerSource() {
  const source = commentSource()
  source.data.students[0].bank = {
    balance: 45,
    totalEarned: 50,
    transactions: [
      { id: '測試01', amount: 20, date: '2026-03-01', reason: '【虛構加分】' },
      { id: '測試02', amount: -5, date: '2026-03-02', reason: '購買【虛構商品】' },
      { id: '測試03', amount: 0, date: '2026-03-03', reason: '使用道具【虛構道具】' },
      {
        id: '測試04', amount: -3, date: '2026-08-01', reason: '【虛構更正】',
        type: 'correction', correctedTxId: '測試01',
      },
      {
        id: '測試05', amount: 2, date: '2026-08-02', reason: '【虛構再更正】',
        type: 'correction', correctedTxId: '測試04',
      },
      { id: '測試06', amount: 4, date: '2026-08-03', reason: '【虛構作廢】', voided: true },
      { id: 7, amount: 6, date: '2026-08-04', reason: '【虛構數字編號】' },
    ],
  }
  source.data.students.push(importStudent(2))
  return source
}

export function singleTransactionSource(fields = {}) {
  return importSource([importStudent(1, { bank: {
    balance: 1, totalEarned: 1,
    transactions: [{ id: '測試01', amount: 1, date: '2026-03-01', ...fields }],
  } })])
}
