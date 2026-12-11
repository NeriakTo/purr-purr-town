import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import {
  added, batch, diff, enterClassroomHistory, member, openClassroomHistory, student,
} from './agent-history-classroom-fixture.js'

export { actionRow, agentRows, button, details, expand, history } from './agent-history-classroom-fixture.js'
export { student }
export const firstJob = { id: '10000000-0000-4000-8000-000000000001', title: '合成職務甲' }
export const dutyJob = { id: '10000000-0000-4000-8000-000000000002', title: '合成值日生' }
export const thirdJob = { id: '10000000-0000-4000-8000-000000000003', title: '合成職務乙' }
export const manual = { id: '10000000-0000-4000-8000-000000000004', name: '合成規則' }
export const late = { id: '10000000-0000-4000-8000-000000000005', name: '合成事件規則' }
export const oldLate = { id: '10000000-0000-4000-8000-000000000006', name: '合成舊事件規則' }
export const event = 'submission.late'
export const today = '2026-12-08'
export const yesterday = '2026-12-07'
export const payrollTime = '2026-12-07T12:00:00+08:00'
const priorSemester = { midterm: { start: '2026-12-07', end: '2026-12-08' }, final: {} }
const latestSemester = { ...priorSemester, midterm: { ...priorSemester.midterm, start: '2026-12-08' } }
const currency = rate => ({ base: { name: '積分' }, tier1: { name: '合成貨幣', rate }, tier2: { name: '貓餅乾', rate: 1000 } })

export const settingsValues = {
  taskTypes: [['合成甲', '合成乙'], ['合成乙', '合成甲']],
  semesterPeriods: [{ '115-1': priorSemester, '114-2': {} }, { '115-1': latestSemester }],
  currentSemester: [undefined, '115-1'],
  schoolCommentClass: [{ grade: null, classNum: 2 }, { grade: 5, classNum: 3 }],
  ruleCategories: [[{ name: '合成類別', icon: '🐾' }], [{ name: '合成類別', icon: '🍀' }]],
  shopMeta: [{ name: '合成商店舊名', icon: '🐾', note: '合成備註' }, { name: '合成商店', icon: '🐾' }],
  currency: [currency(100), currency(200)],
  correctionOverdueGraceDays: [3, 1],
  dutyJobId: [dutyJob, null],
}

export const settingMember = key => {
  const [before, after] = settingsValues[key]
  return member('setting.set', [before === undefined ? added(key, after) : diff(key, before, after)], { setting: { key } })
}

export const newJob = member('job.save', [
  added('title', firstJob.title), added('salary', 11), added('cycle', 'weekly'), added('disabled', false),
], { job: firstJob })
export const editedJob = member('job.save', [
  diff('salary', 9, 11), diff('category', null, 'other'), diff('icon', '🐾', null),
  diff('student_ids', ['10000000-0000-4000-8000-000000000010'], ['legacy_period']),
], { job: firstJob })
export const retiredJob = member('job.retire', [diff('disabled', false, true), diff('duty_job', dutyJob, null)], { job: dutyJob })
export const assigned = member('job.set_assignees', [diff('assignees', [student(5), student(6)], [])],
  { job: firstJob, students: [student(5), student(6)] })
export const roster = date => member('duty.set', [diff('roster', [student(5)], [student(6), student(7)])],
  { date, students: [student(5), student(6), student(7)] })
export const newRule = member('rule.save', [
  added('name', late.name), added('amount', -5), added('disabled', false), added('kind', 'event'), added('event', event),
], { rule: late, amount: -5 })
export const editedRule = member('rule.save', [diff('amount', 1, 3)], { rule: manual, amount: 3 })
export const retiredRule = rule => member('rule.retire', [diff('disabled', false, true)], { rule })
export const receipt = [{ entity: 'account', key: { student_id: student(1).id }, prev_rev: 1, rev: 2 }]
export const payroll = member('payroll.run', receipt, {
  jobs: [firstJob, thirdJob, dutyJob], amount: null, students: [student(1), student(2), student(3)],
  paid: [
    { student: student(1), job: firstJob, period: '2026-W50', amount: 11 },
    { student: student(2), job: firstJob, period: '2026-W50', amount: 11 },
    { student: student(3), job: thirdJob, period: 'once', amount: 13 },
  ],
  skipped_counts: { already_paid: 1, legacy_period: 1, duty_job: 1 },
  result: 'committed', can_undo: true,
})
export const noPayroll = { ...payroll, changes: [], students: [], paid: [], can_undo: false,
  skipped_counts: { already_paid: 3, legacy_period: 0, duty_job: 0 } }
export const dutyPay = member('duty.pay', receipt, {
  date: today, amount: null, students: [student(5), student(6)],
  paid: [5, 6].map(seat => ({ student: student(seat), job: null, date: today, amount: 50 })),
  skipped_counts: { already_paid: 2, legacy_period: 1, duty_job: 0 },
  result: 'committed', can_undo: true,
})

export const managementCases = [
  newJob, editedJob, retiredJob, assigned, roster(today), roster(yesterday), newRule, editedRule, retiredRule(manual),
  ...Object.keys(settingsValues).map(settingMember),
]
export const managementBatch = (id, records) => batch(id, records, payrollTime)

const jobRow = (job, disabled = false) => ({
  entity: 'job', key: { job_id: job.id }, rev: 2,
  value: { title: job.title, salary: 11, cycle: 'weekly', icon: null, category: 'other', disabled, assignee_ids: [] },
})
export const ruleRow = (rule, attributes) => ({
  entity: 'rule', key: { rule_id: rule.id }, rev: 2, value: { name: rule.name, ...attributes },
})

export function managementRows({ archived, extraRows = [] } = {}) {
  return [
    ...DEMO_ROWS.filter(row => row.entity !== 'setting' || !Object.hasOwn(settingsValues, row.key.key)).map(row =>
      archived && row.entity === 'class' ? { ...row, value: { ...row.value, status: 'archived' } } : row),
    jobRow(firstJob), jobRow(dutyJob, true), jobRow(thirdJob),
    ruleRow(manual, { kind: 'manual', amount: 3, disabled: false }),
    ruleRow(late, { kind: 'event', event, amount: -5, disabled: false }),
    ruleRow(oldLate, { kind: 'event', event, amount: -3, disabled: true }),
    ...Object.entries(settingsValues).map(([key, [, after]]) => ({
      entity: 'setting', key: { key }, rev: 2, value: { value: key === 'dutyJobId' ? after?.id ?? null : after },
    })),
    { entity: 'duty_roster', key: { date: today }, rev: 2, value: { student_ids: [student(6).id, student(7).id] } },
    ...extraRows,
  ].filter((row, index, all) =>
    all.findLastIndex(entry => entry.entity === row.entity && JSON.stringify(entry.key) === JSON.stringify(row.key)) === index)
}

export async function enterManagementHistory(page, { records, batches = [managementBatch('合成管理批次', records)],
  section = 'work', pin, rows = managementRows() } = {}) {
  const fixture = await enterClassroomHistory(page, { batches, rows, section, pin })
  const root = await openClassroomHistory(page, section)
  await root.getByRole('combobox', { name: '日期', exact: true }).selectOption(yesterday)
  return { ...fixture, root }
}

export { DEMO_SCOPE }
