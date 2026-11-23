import { noTargets } from './registry.js'
import { InvalidOperationInput, requireId, requireText } from './validation.js'

function prepareAdjustment({ student_id, amount, reason }) {
  requireId(student_id, 'student_id')
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100000) {
    throw new InvalidOperationInput('amount', '金額須為非零整數，絕對值最多 100000')
  }
  const payload = { student_id, amount }
  if (reason !== undefined) {
    requireText(reason, 'reason', 0, 100)
    if (reason.trim()) payload.reason = reason
  }
  return { payload }
}

function projectAdjustment({ payload: { student_id, amount } }, readValue) {
  const entity = 'account'
  const key = { student_id }
  const current = readValue(entity, key)
  if (!current || !Number.isFinite(current.balance) || !Number.isFinite(current.total_earned)) return null
  return [{
    entity, key, value: { balance: current.balance + amount, total_earned: current.total_earned + amount },
  }]
}

export const definitions = [{
  type: 'points.adjust',
  prepare: prepareAdjustment,
  project: projectAdjustment,
  describeTargets: noTargets,
  requiresConnection: false,
}]
