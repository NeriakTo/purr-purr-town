import { importSource, importStudent } from './import-fixtures.js'

export const ruleMarker = '【虛構手動規則標記】'
export const settingMarker = '【虛構一般設定標記】'

export function ruleSource() {
  const student = importStudent(1)
  const source = importSource([student])
  source.data.logs = [{
    date: '2026-09-02',
    tasks: [{ id: 'fixture-task', title: '虛構作業', type: '作業' }],
    status: { [student.id]: { 'fixture-task': 'on_time' } },
  }]
  Object.assign(source.data.settings, {
    behaviorRules: [{ id: 'fixture-rule', label: ruleMarker, amount: -123, type: 'fine', icon: '🐱', category: '作業' }],
    automation: { latePenalty: -17, missingPenalty: 0, dailyQuestBonus: 29 },
    currentSemester: '114-2',
    currency: { base: { name: settingMarker }, tier1: { rate: 12 }, tier2: { rate: 34 } },
    currencyRates: { fish: 56, cookie: 78 },
    taskTypes: [],
    ruleCategories: [],
    semesterPeriods: { midterm: { start: '2026-09-01', end: null }, extra: { end: '2027-01-31' } },
    shop: { name: settingMarker, icon: '🐾', products: [] },
    dutyJobId: null,
  })
  return source
}
