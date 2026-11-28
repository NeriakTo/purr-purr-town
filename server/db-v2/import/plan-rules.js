import { createHash } from 'node:crypto'

const ruleNamespace = Buffer.from('7d0f4c539a1e4b7a8f352c6e1b90a4d8', 'hex')

const eventDefaults = [
  ['latePenalty', 'submission.late', '作業遲交', -10],
  ['missingPenalty', 'submission.missing', '作業缺交', -20],
  ['dailyQuestBonus', 'daily_quest.complete', '每日任務獎勵', 50],
]

const manualDefaults = [
  ['rule_missing_hw', '作業缺交', -200, '📕', '作業'],
  ['rule_good_speak', '發表優良', 100, '🌟', '課堂表現'],
  ['rule_attendance', '全勤獎勵', 500, '🗓️', '秩序'],
]

// Match ppt.class_default_id for the rule category.
function defaultRuleId(classId, code) {
  const bytes = createHash('sha1').update(ruleNamespace).update(`class.create:${classId}:rule:${code}`)
    .digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

function validRuleAmount(value) {
  return Number.isInteger(value) && Math.abs(value) <= 100000
}

export function mapRules(rows, settings, cutoverDate, errors) {
  const classId = rows.classes[0].id
  const effectiveAt = `${cutoverDate}T00:00:00+08:00`
  const rules = []
  const versions = []
  const ids = new Set()

  function addRule(ruleId, event, name, amount, icon, category, path) {
    if (ids.has(ruleId)) {
      errors.push({ code: 'DUPLICATE_IMPORTED_RULE', path, value: ruleId })
      return
    }
    ids.add(ruleId)
    const identity = { class_id: classId, rule_id: ruleId, rev: 1 }
    rules.push({ ...identity, kind: event === null ? 'manual' : 'event', event, disabled: false, last_op_id: null })
    versions.push({ ...identity, name, amount, icon, category, effective_at: effectiveAt })
  }

  const automation = settings.get('automation')
  for (const [key, event, name, fallback] of eventDefaults) {
    const raw = automation?.raw
    const amount = raw && Object.hasOwn(raw, key) ? raw[key] : fallback
    const path = `${automation?.source_path ?? '/data/settings/automation'}/${key}`
    if (!validRuleAmount(amount)) {
      errors.push({ code: 'INVALID_EVENT_RULE_AMOUNT', path, value: amount })
      continue
    }
    addRule(defaultRuleId(classId, event), event, name, amount, null, null, path)
  }

  if (settings.has('behaviorRules')) {
    for (const { id, raw, source_path: path } of rows.rules) {
      const { label, amount, icon = null, category = null } = raw
      const fields = [
        ['label', label, typeof label === 'string' && label.length > 0 && [...label].length <= 100],
        ['amount', amount, validRuleAmount(amount)],
        ['icon', icon, icon === null || typeof icon === 'string'],
        ['category', category, category === null || typeof category === 'string'],
      ]
      for (const [field, value, valid] of fields) {
        if (!valid) errors.push({ code: 'INVALID_MANUAL_RULE', path: `${path}/${field}`, value })
      }
      if (fields.every(([, , valid]) => valid)) addRule(id, null, label, amount, icon, category, path)
    }
  } else {
    for (const [code, name, amount, icon, category] of manualDefaults) {
      addRule(defaultRuleId(classId, code), null, name, amount, icon, category, '/data/settings/behaviorRules')
    }
  }

  return { rules, rule_versions: versions }
}
