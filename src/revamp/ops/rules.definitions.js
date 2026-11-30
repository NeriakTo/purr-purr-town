import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

export const RULE_EVENTS = Object.freeze({
  'daily_quest.complete': '每日任務完成獎勵',
  'submission.late': '遲交扣分',
  'submission.missing': '缺交扣分',
  'correction.confirmed': '訂正確認',
  'correction.overdue': '訂正逾期',
})

const targetOf = ({ rule_id }) => ({ entity: 'rule', key: { rule_id } })

function describeTargets({ payload }) {
  const target = targetOf(payload)
  return { expectTarget: target, targets: [target], subject: target }
}

function prepareSave({ rule_id, kind, event, name, amount, icon, category }, { randomUUID }) {
  if (rule_id === undefined) rule_id = newEntityId(randomUUID, 'rule_id')
  requireId(rule_id, 'rule_id')
  requireText(name, 'name', 1, 100)
  if (!name.trim()) throw new InvalidOperationInput('name', '請輸入名稱')
  if (kind !== 'manual' && kind !== 'event') throw new InvalidOperationInput('kind', '無效的規則種類')
  if ((kind === 'event' && !Object.hasOwn(RULE_EVENTS, event)) || (kind === 'manual' && event !== undefined)) {
    throw new InvalidOperationInput('event', '無效的規則事件')
  }
  if (!Number.isInteger(amount) || Math.abs(amount) > 100000) {
    throw new InvalidOperationInput('amount', '金額須為絕對值不超過 100000 的整數')
  }
  const payload = { rule_id, kind, name, amount }
  if (kind === 'event') payload.event = event
  for (const [field, value] of Object.entries({ icon, category })) {
    if (value == null) continue
    requireText(value, field, 0, Infinity)
    payload[field] = value
  }
  return { payload, expect: 'auto' }
}

function prepareRetire({ rule_id }) {
  requireId(rule_id, 'rule_id')
  return { payload: { rule_id }, expect: 'auto' }
}

function projectSave({ payload }) {
  const { kind, event = null, name, amount, icon = null, category = null } = payload
  return [{ ...targetOf(payload), value: { kind, event, name, amount, icon, category, disabled: false } }]
}

function projectRetire({ payload }, readValue) {
  const target = targetOf(payload)
  return readValue(target.entity, target.key) ? [{ ...target, value: { disabled: true } }] : null
}

export const definitions = [
  { type: 'rule.save', prepare: prepareSave, project: projectSave, describeTargets },
  { type: 'rule.retire', prepare: prepareRetire, project: projectRetire, describeTargets },
]
