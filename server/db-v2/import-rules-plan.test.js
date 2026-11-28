import { expect, it } from 'vitest'
import { planImport } from './import/plan.js'
import { convertForImport, importDecisions, importOptions, importSource } from './test-support/import-fixtures.js'
import { ruleMarker, ruleSource, settingMarker } from './test-support/import-rule-fixtures.js'

function planned(source, decisions) {
  const converted = convertForImport(source, decisions)
  expect(converted.errors).toEqual([])
  return { plan: planImport(converted, importOptions), converted }
}

function settings(plan) {
  return Object.fromEntries(plan.settings_entries.map(row => [row.key, row.value]))
}

it('保留來源手動規則、三個事件金額（含零）、設定白名單與明示學期', () => {
  const source = ruleSource()
  const { plan, converted } = planned(source)
  const { class_id } = plan
  const rule_id = converted.rows.rules[0].id
  const effective_at = '2026-11-15T00:00:00+08:00'
  expect(plan.errors).toEqual([])
  expect(plan.rules).toHaveLength(4)
  expect(plan.rules).toContainEqual({ class_id, rule_id, kind: 'manual', event: null, disabled: false, rev: 1, last_op_id: null })
  expect(plan.rule_versions).toContainEqual({
    class_id, rule_id, rev: 1, name: ruleMarker, amount: -123, icon: '🐱', category: '作業', effective_at,
  })
  expect(Object.fromEntries(plan.rules.filter(row => row.event).map(row => [
    row.event, plan.rule_versions.find(version => version.rule_id === row.rule_id).amount,
  ]))).toEqual({ 'submission.late': -17, 'submission.missing': 0, 'daily_quest.complete': 29 })
  expect(plan.rule_versions.every(row => row.effective_at === effective_at)).toBe(true)
  expect(settings(plan)).toEqual({
    currency: source.data.settings.currency, taskTypes: [], ruleCategories: [],
    semesterPeriods: source.data.settings.semesterPeriods,
    shopMeta: { name: settingMarker, icon: '🐾' }, currentSemester: '114-2',
  })
  for (const row of plan.settings_entries) expect(row).toMatchObject({ class_id, rev: 1, last_op_id: null })
})

it('手動規則整組缺席補三條，空清單照空，事件逐條補缺，缺省學期依切換日', () => {
  const source = importSource()
  source.data.updatedAt = '2026-02-01'
  const { plan } = planned(source, { ...importDecisions, cutoverDate: '2026-08-01' })
  expect(plan.errors).toEqual([])
  expect(plan.rules.filter(row => row.kind === 'manual')).toHaveLength(3)
  expect(plan.rules.filter(row => row.kind === 'event')).toHaveLength(3)
  expect(Object.keys(settings(plan)).sort()).toEqual(['currency', 'currentSemester', 'ruleCategories', 'shopMeta', 'taskTypes'])
  expect(settings(plan).currentSemester).toBe('115-1')

  source.data.settings = { behaviorRules: [], automation: { latePenalty: 0 }, taskTypes: [] }
  const { plan: empty } = planned(source)
  expect(empty.errors).toEqual([])
  expect(empty.rules.filter(row => row.kind === 'manual')).toEqual([])
  expect(empty.rule_versions.map(row => row.amount)).toEqual([0, -20, 50])
  expect(settings(empty).taskTypes).toEqual([])
})

it('只有舊幣別費率時依舊畫面讀取，缺少的費率保留預設', () => {
  const source = importSource()
  source.data.settings.currencyRates = { fish: '250' }
  const { plan } = planned(source)
  expect(plan.errors).toEqual([])
  expect(settings(plan).currency).toEqual({
    base: { name: '積分', icon: '💎' },
    tier1: { name: '小魚乾', rate: 250, icon: '🐟' },
    tier2: { name: '貓餅乾', rate: 1000, icon: '🍪' },
  })
})

it('轉換決定未提供切換日時，對照回報規則生效日缺漏', () => {
  const { plan, converted } = planned(ruleSource(), { semesterRule: 'month' })
  expect(converted.rows.migration_batches[0].cutover_date).toBeNull()
  expect(plan.errors).toContainEqual({
    code: 'MISSING_RULE_EFFECTIVE_DATE', path: '/decisions/cutoverDate', value: null,
  })
})

it.each([
  [{ behaviorRules: [{ id: 'fixture-rule', label: '', amount: 20 }] }, 'INVALID_MANUAL_RULE', '/data/settings/behaviorRules/0/label'],
  [{ automation: { latePenalty: '0' } }, 'INVALID_EVENT_RULE_AMOUNT', '/data/settings/automation/latePenalty'],
  [{ currency: { base: {}, tier1: { rate: 0 }, tier2: { rate: 1 } } }, 'INVALID_IMPORTED_SETTING', '/data/settings/currency'],
  [{ currencyRates: { cookie: 100001 } }, 'INVALID_IMPORTED_SETTING', '/data/settings/currencyRates'],
  [{ taskTypes: ['作業', '作業'] }, 'INVALID_IMPORTED_SETTING', '/data/settings/taskTypes'],
  [{ semesterPeriods: { extra: { start: '2026-02-31' } } }, 'INVALID_IMPORTED_SETTING', '/data/settings/semesterPeriods'],
  [{ shop: { icon: 7 } }, 'INVALID_IMPORTED_SETTING', '/data/settings/shop'],
  [{ currentSemester: '1155-1' }, 'INVALID_IMPORTED_SEMESTER', '/data/settings/currentSemester'],
])('拒絕不合法來源 %j', (input, code, path) => {
  const source = importSource()
  source.data.settings = input
  const converted = convertForImport(source)
  expect(converted.errors).toEqual([])
  expect(planImport(converted, importOptions).errors).toContainEqual(expect.objectContaining({ code, path }))
})
