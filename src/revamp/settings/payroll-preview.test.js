import { expect, test } from 'vitest'

const loaded = import.meta.glob('./payroll-preview.js', { eager: true })
const build = input => loaded['./payroll-preview.js']?.buildPayrollPreview(input)
const payroll = (job_id, overrides) => ({
  job_id, pay_date: '2026-11-15', period: '2026-11', first_day: '2026-11-01',
  needs_legacy_confirmation: false, paid_students: [], ...overrides,
})
const job = (id, assignee_ids, overrides) => ({
  id, assignee_ids, title: id, salary: 10, cycle: 'monthly', ...overrides,
})
const students = new Map([
  ['a', { id: 'a', enrollment_status: 'enrolled' }],
  ['b', { id: 'b', enrollment_status: 'home_study' }],
  ['c', { id: 'c', enrollment_status: 'transferred' }],
])
const input = {
  today: '2026-11-15', students, dutyId: 'duty', cycles: new Set(['monthly']),
  jobs: [job('regular', ['a', 'b', 'c']), job('second', ['b']), job('duty', []), job('legacy', ['a'])],
  payroll: [
    payroll('regular', { paid_students: [{ student_id: 'a', paid_on: '2026-11-14' }] }),
    payroll('second'),
    payroll('duty'),
    payroll('legacy', { needs_legacy_confirmation: true }),
  ],
}

test('每職務只列一邊，部分已發留在原列，總人數以村民去重', () => {
  expect(build(input)).toMatchObject({
    ready: true, count: 1, total: 20,
    payable: [{ id: 'regular', unpaid: [students.get('b')], paid: [{ student: students.get('a'), paid_on: '2026-11-14' }] },
      { id: 'second', unpaid: [students.get('b')] }],
    skipped: [{ id: 'duty', reason: 'duty_job' }, { id: 'legacy', reason: 'legacy_period' }],
  })
})

test('另勾跨切換日時只包入當期且勾選的職務', () => {
  expect(build({ ...input, includeLegacy: true, excluded: new Set(['second']) })).toMatchObject({
    count: 2, total: 20,
    payable: [{ id: 'regular', period: '2026-11' }, { id: 'legacy', period: '2026-11' }],
  })
})

test.each([
  ['舊格式', [payroll('regular', { paid_students: undefined })], '2026-11-15'],
  ['臺灣午夜', input.payroll, '2026-11-16'],
])('%s 不可確認發薪', (_label, rows, today) => {
  expect(build({ ...input, payroll: rows, today })).toMatchObject({ ready: false })
})
