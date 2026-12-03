import { CANCEL_ALREADY_SETTLED } from '../sender/cancellation.js'
import { receiptAmounts } from '../checkin-result/result-evidence.js'
import { outcomeOf } from '../task-overview/task-overview-write.js'

const pending = outcome => ['pending', 'unknown'].includes(outcome.kind)
const errors = {
  TX_NOT_REVERSIBLE: '這一筆扣分現在不能連結，請重新選擇。',
  LEGACY_EFFECT_UNRESOLVED: '這筆作業有尚未處理的舊扣分。',
}

export function historyOutcome(data, events, id) {
  const outcome = outcomeOf(data, events, id)
  if (outcome.attention?.reason === CANCEL_ALREADY_SETTLED && outcome.attention.receipt?.status === 'committed') {
    return { kind: 'committed', receipt: outcome.attention.receipt }
  }
  if (outcome.kind === 'unknown') {
    const receipt = data?.operations?.find(operation => operation.op_id === id)?.receipt
    if (receipt?.status === 'committed') return { kind: 'committed', receipt }
  }
  return outcome
}

export function historySummary(result, outcomes) {
  const summary = { pending: 0, committed: 0, deduction: 0, estimate: 0, refund: 0, oldDay: false, restorable: false, error: '' }
  const paired = result.operations.some(operation => operation.type === 'legacy_effect.resolve')
  let resolutionCommitted = false
  let statusRejected = false
  let statusRestorable = false

  for (const [index, operation] of result.operations.entries()) {
    const outcome = outcomes[index]
    const status = operation.type === 'submission.set_status'
    if (pending(outcome)) {
      summary.pending++
      if (status) {
        summary.estimate += result.estimates[index] ?? 0
        statusRestorable ||= outcome.kind === 'pending'
      }
    } else if (outcome.kind === 'committed') {
      const receipt = outcome.receipt
      if (status) {
        if (receipt.result?.noop === false) {
          summary.committed++
          statusRestorable = true
          const { deduction } = receiptAmounts(receipt, result.taskId)
          if (deduction > 0) summary.deduction += deduction
          if (deduction < 0) summary.refund -= deduction
        }
        summary.oldDay ||= Boolean(receipt.warnings?.some(warning => warning.code === 'LEGACY_DAY_NO_DAILY_QUEST'))
      } else {
        resolutionCommitted = true
        summary.committed++
      }
    } else if (['rejected', 'held', 'programmer_error'].includes(outcome.kind)) {
      const reason = errors[outcome.attention?.code]
      if (reason || !summary.error) summary.error = reason || '有變更未送成。'
      statusRejected ||= status
    }
  }

  if (resolutionCommitted && statusRejected) summary.error = '這筆舊扣分已裁決，狀態未改成。'
  summary.restorable = !result.restoreStarted && statusRestorable && (!paired || summary.pending === 0)
  return summary
}
