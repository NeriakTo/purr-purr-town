const isTransactionChange = ({ kind }) => kind === 'correction' || kind === 'reversal'

// 以十進位對齊小數位再加總，避免浮點誤差使有效金額比對失敗。
export function sumAmounts(amounts) {
  let total = 0n
  let places = 0
  for (const amount of amounts) {
    const [mantissa, exponent = '0'] = String(amount).split('e')
    const [integer, fraction = ''] = mantissa.split('.')
    const digits = BigInt(integer + fraction)
    const amountPlaces = fraction.length - Number(exponent)
    if (amountPlaces > places) {
      total *= 10n ** BigInt(amountPlaces - places)
      places = amountPlaces
    }
    total += digits * 10n ** BigInt(places - amountPlaces)
  }
  return Number(total + 'e-' + places)
}

export function describeTransaction(transaction, transactions) {
  const rootTransactionId = isTransactionChange(transaction)
    ? transaction.root_transaction_id : transaction.transaction_id
  const root = isTransactionChange(transaction)
    ? transactions.find(row => row.transaction_id === rootTransactionId && row.student_id === transaction.student_id)
    : transaction
  if (!root) return { kind: 'root_missing', rootTransactionId }

  const changes = transactions.filter(row =>
    row.student_id === root.student_id && row.root_transaction_id === rootTransactionId && isTransactionChange(row))
  const effectiveAmount = sumAmounts([root.amount, ...changes.map(row => row.amount)])
  const reversed = changes.some(row => row.kind === 'reversal')
  const restricted = root.kind === 'migration_opening_adjustment' || root.kind === 'legacy_orphan_correction'
    || (root.kind === 'item_use' && root.amount === 0)
  const purchase = root.kind === 'shop_purchase' && root.origin === 'op'
  let correctReason = null
  let reverseReason = null
  if (reversed) correctReason = reverseReason = 'TX_ALREADY_REVERSED'
  if (effectiveAmount === 0) reverseReason = 'TX_ALREADY_REVERSED'
  if (restricted) correctReason = 'TX_NOT_REVERSIBLE'
  if (restricted || purchase) reverseReason = 'TX_NOT_REVERSIBLE'

  return {
    kind: 'found', root, effectiveAmount, reversed,
    canCorrect: correctReason === null, canReverse: reverseReason === null,
    correctReason, reverseReason,
  }
}

export function pendingTransactionChanges(operations) {
  const pending = new Map()
  for (const operation of operations) {
    if (operation.type === 'tx.correct' || operation.type === 'tx.reverse') {
      pending.set(operation.payload.transaction_id, operation)
    }
  }
  return pending
}

export function pendingUndos(operations) {
  const pending = new Map()
  for (const operation of operations) {
    if (operation.type === 'op.undo') pending.set(operation.payload.target_op_id, operation)
  }
  return pending
}
