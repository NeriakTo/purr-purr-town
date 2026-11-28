import { validCutoverDate } from '../../migration/decisions.js'
import { classDefaultId } from './class-default-id.js'

const defaultJobs = [
  ['job_class_leader', '班長', 300, '👑', 'cadre'],
  ['job_health_leader', '衛生長', 200, '🧹', 'cleaning'],
  ['job_line_leader', '路隊長', 100, '🚶', 'cadre'],
]
const cycles = new Set(['daily', 'weekly', 'monthly', 'semester', 'once'])
const categories = new Set(['cadre', 'cleaning', 'other'])

function validLegacyId(value) {
  return (typeof value === 'string' && value !== '') || Number.isFinite(value)
}

function jobRow(classId, jobId, { title, salary, icon, cycle, category }, origin) {
  return {
    class_id: classId, job_id: jobId, title, salary, icon: icon ?? null, cycle, category: category ?? null,
    disabled: false, assignee_ids: [], origin, rev: 1, last_op_id: null,
  }
}

function mapJobs(rows, jobsSetting, classId, errors) {
  if (!jobsSetting) {
    return defaultJobs.map(([code, title, salary, icon, category]) =>
      jobRow(classId, classDefaultId(classId, 'job', code), { title, salary, icon, cycle: 'weekly', category }, 'op'),
    )
  }

  const jobs = new Map()
  for (const { id, raw, source_path: path } of rows.jobs) {
    const validFields = {
      id: validLegacyId(raw.id),
      title: typeof raw.title === 'string' && raw.title !== '' && [...raw.title].length <= 100,
      salary: Number.isInteger(raw.salary) && raw.salary >= 0 && raw.salary <= 100000,
      cycle: cycles.has(raw.cycle),
      icon: !Object.hasOwn(raw, 'icon') || typeof raw.icon === 'string',
      category: !Object.hasOwn(raw, 'category') || categories.has(raw.category),
    }
    const invalid = Object.keys(validFields).filter(field => !validFields[field])
    for (const field of invalid) {
      errors.push({ code: 'INVALID_IMPORTED_JOB', path: path + '/' + field, value: raw[field] })
    }
    if (jobs.has(id)) {
      errors.push({ code: 'DUPLICATE_IMPORTED_JOB', path, value: id })
    } else if (!invalid.length) {
      jobs.set(id, jobRow(classId, id, raw, 'migration'))
    }
  }
  return [...jobs.values()]
}

function assignJobs(rows, jobs, studentIds, errors) {
  const assignees = new Map(jobs.map(job => [job.job_id, new Set()]))
  for (const { job_id: jobId, student_id: studentId, source_path: path, raw } of rows.job_assignments) {
    const roster = assignees.get(jobId)
    if (!roster) {
      errors.push({ code: 'INVALID_IMPORTED_JOB_REFERENCE', path, value: jobId })
    } else if (!validLegacyId(raw) || !studentIds.has(studentId)) {
      errors.push({ code: 'INVALID_IMPORTED_JOB_ASSIGNEE', path, value: raw })
    } else if (roster.has(studentId)) {
      errors.push({ code: 'DUPLICATE_IMPORTED_JOB_ASSIGNEE', path, value: raw })
    } else {
      roster.add(studentId)
    }
  }
  for (const job of jobs) job.assignee_ids = [...assignees.get(job.job_id)]
}

function mapDailyDuties(rows, studentsByLegacyId, errors) {
  const [row, extra] = rows
  if (!row) return []
  if (extra) {
    errors.push({ code: 'INVALID_IMPORTED_DUTY', path: extra.source_path, value: extra.raw })
    return []
  }

  const { raw: { date = null, studentIds = [], paid = false }, source_path: path } = row
  const roster = new Set()
  const validFields = {
    date: date === null
      ? Array.isArray(studentIds) && studentIds.length === 0 && paid !== true
      : validCutoverDate(date) && !date.startsWith('0000-'),
    studentIds: Array.isArray(studentIds),
    paid: typeof paid === 'boolean',
  }
  const invalid = Object.keys(validFields).filter(field => !validFields[field])
  if (invalid.length) {
    for (const field of invalid) {
      errors.push({ code: 'INVALID_IMPORTED_DUTY', path: path + '/' + field, value: row.raw[field] })
    }
    return []
  }
  if (date === null) return []

  for (const [index, legacyId] of studentIds.entries()) {
    const studentId = studentsByLegacyId.get(String(legacyId))
    const studentPath = path + '/studentIds/' + index
    if (!validLegacyId(legacyId) || !studentId) {
      errors.push({ code: 'INVALID_IMPORTED_DUTY_STUDENT', path: studentPath, value: legacyId })
    } else if (roster.has(studentId)) {
      errors.push({ code: 'DUPLICATE_IMPORTED_DUTY_STUDENT', path: studentPath, value: legacyId })
    } else {
      roster.add(studentId)
    }
  }
  return [{ class_id: row.class_id, duty_date: date, student_ids: [...roster], rev: 1, last_op_id: null }]
}

function mapDutyJobSetting(source, sourceJobs, jobs, errors) {
  if (!source) return null
  const { raw, class_id, source_path: path } = source
  const jobId = raw === null ? null : sourceJobs.find(row => String(row.legacy_id) === String(raw))?.id
  if (raw !== null && (!validLegacyId(raw) || !jobs.some(job => job.job_id === jobId))) {
    errors.push({ code: 'INVALID_IMPORTED_DUTY_JOB', path, value: raw })
    return null
  }
  return { class_id, key: 'dutyJobId', value: jobId, rev: 1, last_op_id: null }
}

export function mapDuty(rows, settings, classId, errors) {
  const jobs = mapJobs(rows, settings.get('jobs'), classId, errors)
  const studentsByLegacyId = new Map(rows.students.map(row => [String(row.legacy_id), row.id]))
  assignJobs(rows, jobs, new Set(studentsByLegacyId.values()), errors)
  return {
    jobs,
    daily_duties: mapDailyDuties(rows.daily_duties, studentsByLegacyId, errors),
    dutyJobSetting: mapDutyJobSetting(settings.get('dutyJobId'), rows.jobs, jobs, errors),
  }
}
