import { taipeiDate } from '../passport/passbook-model.js'
import { shownDate } from '../ui/date-text.js'

export const canAssign = student => ['enrolled', 'home_study'].includes(student?.enrollment_status)
const validDay = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && taipeiDate(date) === date
const validPaid = entry => typeof entry?.student_id === 'string' && validDay(entry.paid_on)

export function periodLabel(row) {
  if (row.period === 'once') return '一次性'
  if (/^\d{4}-W\d\d$/.test(row.period) && validDay(row.first_day)) {
    const last = new Date(row.first_day)
    last.setUTCDate(last.getUTCDate() + 6)
    return shownDate(row.first_day) + '～' + shownDate(last.toISOString().slice(0, 10))
  }
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(row.period)
  if (month) return month[1] + ' 年 ' + Number(month[2]) + ' 月'
  return typeof row.period === 'string' ? shownDate(row.period) : row.period
}

export function buildPayrollPreview({ jobs, payroll = [], students, dutyId, today, cycles,
  includeLegacy = false, excluded = new Set() }) {
  const payable = []
  const skipped = []
  const candidates = []
  const people = new Set()
  let total = 0
  const byId = new Map(payroll.map(row => [row.job_id, row]))

  for (const job of jobs) {
    if (!cycles.has(job.cycle) || job.disabled || (!job.salary && job.id !== dutyId)) continue
    const assigned = [...new Set(job.assignee_ids)].map(id => students.get(id)).filter(canAssign)
    if (!assigned.length && job.id !== dutyId) continue
    const data = byId.get(job.id)
    if (data?.pay_date !== today || typeof data.period !== 'string' || typeof data.needs_legacy_confirmation !== 'boolean' ||
        !Array.isArray(data.paid_students) || !data.paid_students.every(validPaid)) return { ready: false }

    const byStudent = new Map(data.paid_students.map(entry => [entry.student_id, entry.paid_on]))
    const paid = assigned.filter(student => byStudent.has(student.id))
      .map(student => ({ student, paid_on: byStudent.get(student.id) }))
    const unpaid = assigned.filter(student => !byStudent.has(student.id))
    const row = { ...job, ...data, paid, unpaid, amount: unpaid.length * job.salary }
    if (job.id === dutyId) skipped.push({ ...row, reason: 'duty_job' })
    else if (!unpaid.length) skipped.push({ ...row, reason: 'already_paid' })
    else if (data.needs_legacy_confirmation && !includeLegacy) skipped.push({ ...row, reason: 'legacy_period' })
    else {
      candidates.push(row)
      if (excluded.has(job.id)) continue
      payable.push(row)
      for (const student of unpaid) people.add(student.id)
      total += row.amount
    }
  }
  return { ready: true, payable, candidates, skipped, count: people.size, total }
}

export const villagerLabel = student => student.seat_number == null ? student.name : `${student.seat_number}號 ${student.name}`
