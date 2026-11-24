import { expect, it } from 'vitest'
import { describeTransaction, pendingTransactionChanges } from './ledger-state.js'

const root = { transaction_id: '根交易', student_id: '測試學生', kind: 'adjust', amount: 10, origin: 'op' }
const change = (transaction_id, kind, amount) => ({
  transaction_id, student_id: root.student_id, root_transaction_id: root.transaction_id, kind, amount,
})

it('從更正回到根交易，累計同根的更正與沖回', () => {
  const first = change('第一次更正', 'correction', -4)
  const second = change('第二次更正', 'correction', 1)
  const unrelated = { ...first, transaction_id: '其他交易', root_transaction_id: '另一筆根交易' }
  const transactions = [second, root, unrelated, first]
  expect(describeTransaction(first, transactions)).toMatchObject({
    kind: 'found', root, effectiveAmount: 7, reversed: false, canCorrect: true, canReverse: true,
    correctReason: null, reverseReason: null,
  })
  const reversal = change('沖回', 'reversal', -7)
  expect(describeTransaction(reversal, [...transactions, reversal])).toMatchObject({
    kind: 'found', root, effectiveAmount: 0, reversed: true, canCorrect: false, canReverse: false,
    correctReason: 'TX_ALREADY_REVERSED', reverseReason: 'TX_ALREADY_REVERSED',
  })
})

it('加總小數金額後可直接用來比對後端有效金額', () => {
  const decimal = { ...root, amount: 0.1 }
  const correction = change('更正', 'correction', 0.2)
  expect(describeTransaction(decimal, [decimal, correction]).effectiveAmount).toBe(0.3)
})

it.each([
  ['migration_opening_adjustment', 'migration', 10, 'TX_NOT_REVERSIBLE', 'TX_NOT_REVERSIBLE'],
  ['legacy_orphan_correction', 'migration', 10, 'TX_NOT_REVERSIBLE', 'TX_NOT_REVERSIBLE'],
  ['item_use', 'op', 0, 'TX_NOT_REVERSIBLE', 'TX_NOT_REVERSIBLE'],
  ['item_use', 'op', -1, null, null],
  ['shop_purchase', 'op', -10, null, 'TX_NOT_REVERSIBLE'],
  ['shop_purchase', 'migration', -10, null, null],
])('依交易種類、來源及金額判定是否可處理 %#', (kind, origin, amount, correctReason, reverseReason) => {
  const transaction = { ...root, kind, origin, amount }
  expect(describeTransaction(transaction, [transaction])).toMatchObject({
    kind: 'found', root: transaction, effectiveAmount: amount, reversed: false,
    canCorrect: correctReason === null, canReverse: reverseReason === null, correctReason, reverseReason,
  })
})

it('有效金額為零仍可更正，且零元沖回也算已沖回', () => {
  const correction = change('更正為零', 'correction', -10)
  expect(describeTransaction(root, [root, correction])).toMatchObject({
    effectiveAmount: 0, reversed: false, canCorrect: true, canReverse: false,
    correctReason: null, reverseReason: 'TX_ALREADY_REVERSED',
  })
  const reversal = change('沖回零元', 'reversal', 0)
  expect(describeTransaction(root, [root, correction, reversal])).toMatchObject({
    effectiveAmount: 0, reversed: true, canCorrect: false, canReverse: false,
  })
})

it('找不到根交易時回傳明確結果', () => {
  expect(describeTransaction(change('更正', 'correction', 1), [])).toEqual({
    kind: 'root_missing', rootTransactionId: root.transaction_id,
  })
})

it('以根交易編號索引待結清的更正及沖回', () => {
  const correction = { type: 'tx.correct', payload: { transaction_id: '甲' }, status: 'sending' }
  const reversal = { type: 'tx.reverse', payload: { transaction_id: '乙' }, status: 'cancelling' }
  const other = { type: 'points.adjust', payload: { transaction_id: '丙' } }
  expect(pendingTransactionChanges([correction, reversal, other]))
    .toEqual(new Map([['甲', correction], ['乙', reversal]]))
  expect(pendingTransactionChanges([])).toEqual(new Map())
})
