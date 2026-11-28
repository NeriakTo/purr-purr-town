import { sameBoardScope } from './board-write.js'

export function summarizeDutyPayReceipt(scope, date, operation, receipt) {
  if (!sameBoardScope(scope, operation) || !sameBoardScope(scope, receipt) ||
      operation.type !== 'duty.pay' || receipt.type !== operation.type ||
      operation.payload.date !== date || receipt.op_id !== operation.op_id) return

  const { paid, skipped, transactions, noop } = receipt.result ?? {}
  if (!Array.isArray(paid) || !Array.isArray(skipped) || !Array.isArray(transactions) ||
      typeof noop !== 'boolean' || (noop && paid.length)) return
  if (paid.some(item => item?.date !== date || typeof item.student_id !== 'string' ||
      !Number.isFinite(item.amount) || item.amount <= 0 || typeof item.transaction_id !== 'string' ||
      !transactions.includes(item.transaction_id))) return
  if (skipped.some(item => item?.date !== date || typeof item.student_id !== 'string' ||
      (item.reason !== 'already_paid' && item.reason !== 'legacy_period'))) return
  const alreadyPaid = skipped.filter(item => item.reason === 'already_paid').length
  return { paid: paid.length, alreadyPaid, legacy: skipped.length - alreadyPaid }
}
