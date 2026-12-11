import { sameBoardScope } from './board-write.js'
import { dutyJobTarget } from './board-duty-job.js'

export function operationTarget(operation) {
  const { type, payload } = operation
  if (type === 'duty.set' || type === 'duty.pay') return JSON.stringify([type, payload.date])
  if (type === 'announcement.save' || type === 'announcement.remove') {
    return JSON.stringify(['announcement', payload.announcement_id])
  }
  return dutyJobTarget(type, payload)
}

export function latestBoardOperations(scope, operations, attention, submitted = []) {
  const latest = new Map()
  function remember(operation, fields) {
    if (!sameBoardScope(scope, operation)) return
    const target = operationTarget(operation)
    if (!target || operation.client_seq < latest.get(target)?.operation.client_seq) return
    latest.set(target, { operation, ...fields })
  }
  for (const operation of submitted) remember(operation)
  for (const operation of operations) remember(operation, { pending: true })
  for (const item of attention) {
    if (sameBoardScope(scope, item) && item.op_id === item.operation?.op_id &&
        item.op_id === item.receipt?.op_id && item.receipt.status === 'rejected' &&
        (!item.receipt.op_type || item.operation.type === item.receipt.op_type)) {
      remember(item.operation, { rejection: item })
    }
  }
  return latest
}

export function confirmedDutyPay(scope, date, operations, transactions) {
  const payments = new Map(operations
    .filter(op => sameBoardScope(scope, op) && op.type === 'duty.pay' && op.payload.date === date)
    .map(op => [op.op_id, op]))
  const scoped = transactions.filter(tx => sameBoardScope(scope, tx))
  const reversed = new Set(scoped.filter(tx => tx.kind === 'reversal' && !tx.voided && !tx.chain_broken)
    .map(tx => tx.root_transaction_id))
  const byStudent = new Map()
  for (const tx of scoped) {
    const op = payments.get(tx.op_id)
    if (!op || tx.class_seq !== op.class_seq || tx.kind !== 'payroll' || !(tx.amount > 0) ||
        !Number.isFinite(tx.amount) || tx.voided || tx.chain_broken || reversed.has(tx.transaction_id)) continue
    const previous = byStudent.get(tx.student_id)
    if (!previous || previous.class_seq < tx.class_seq) byStudent.set(tx.student_id, tx)
  }
  return Object.fromEntries([...byStudent].map(([studentId, tx]) => [studentId, tx.amount]))
}
