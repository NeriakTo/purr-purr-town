import { CONVERTER_VERSION } from '../../migration/convert.js'
import { validCutoverDate } from '../../migration/decisions.js'

import { mapAnnouncements, mapComments, mapGroups, mapSeating } from './plan-classroom.js'
import { mapDuty } from './plan-duty.js'
import { mapEffects } from './plan-effects.js'
import { mapTransactions } from './plan-ledger.js'
import { mapRules } from './plan-rules.js'
import { mapSchoolwork } from './plan-schoolwork.js'
import { mapSettings } from './plan-settings.js'
import { mapShop } from './plan-shop.js'

export const IMPORTER_VERSION = 'v2-import-r8'
export const DEFAULT_IMPORT_MODE = 'trial'

export function isImportMode(mode) {
  return mode === DEFAULT_IMPORT_MODE || mode === 'formal'
}

function issue(code, path, value = null) {
  return { code, path, value }
}

function hasLength(value, min, max) {
  if (typeof value !== 'string') return false
  const length = [...value].length
  return length >= min && length <= max
}

function validateOptions({ teacherId, classStatus, schoolYear, alias }, errors) {
  if (typeof teacherId !== 'string' || teacherId.length === 0) {
    errors.push(issue('INVALID_TEACHER_ID', '/options/teacherId', teacherId))
  }
  if (!['active', 'archived'].includes(classStatus)) {
    errors.push(issue('INVALID_CLASS_STATUS', '/options/classStatus', classStatus))
  }
  if (schoolYear != null && !hasLength(schoolYear, 1, 20)) {
    errors.push(issue('INVALID_SCHOOL_YEAR', '/options/schoolYear', schoolYear))
  }
  if (alias != null && !hasLength(alias, 0, 100)) {
    errors.push(issue('INVALID_ALIAS', '/options/alias', alias))
  }
}

function validateConverted(rows, report, errors) {
  if (report?.ready_for_import !== true) {
    errors.push(issue('NOT_READY_FOR_IMPORT', '', report?.ready_for_import))
  }
  if (report?.converter_version !== CONVERTER_VERSION) {
    errors.push(issue('CONVERTER_VERSION_MISMATCH', '', report?.converter_version))
  }
  if (!Array.isArray(rows?.classes) || rows.classes.length !== 1) {
    errors.push(issue('INVALID_CLASS_COUNT', '/data', rows?.classes?.length))
    return
  }
  const classId = rows.classes[0]?.id
  for (const records of Object.values(rows)) {
    for (const row of records) {
      if (row.class_id !== classId) {
        errors.push(issue('CLASS_ID_MISMATCH', row.source_path, row.class_id))
      }
    }
  }
}

function mapClass(row, options, cutoverDate, errors, notices) {
  const namePath = row.raw.className == null && row.name != null ? '/className' : row.source_path + '/className'
  if (typeof row.name !== 'string' || row.name.length === 0) {
    errors.push(issue('INVALID_CLASS_NAME', namePath, row.name))
  } else if (!hasLength(row.name, 1, 100)) {
    notices.push(issue('CLASS_NAME_TOO_LONG', namePath, row.name))
  }
  if (row.teacher !== null && typeof row.teacher !== 'string') {
    errors.push(issue('INVALID_CLASS_TEACHER', row.source_path + '/teacher', row.teacher))
  }

  return {
    class_id: row.id,
    source_path: row.source_path,
    name: row.name,
    teacher: row.teacher,
    school_year: options.schoolYear ?? null,
    alias: options.alias ?? null,
    status: options.classStatus,
    cutover_date: cutoverDate,
    class_seq: 0,
    rev: 1,
    last_op_id: null,
  }
}

function mapBatch(batch, snapshot, converterNotices, importNotices, options) {
  const { teacherId, classStatus, schoolYear, alias } = options
  return {
    batch_id: batch.id,
    class_id: batch.class_id,
    converter_version: batch.converter_version,
    importer_version: IMPORTER_VERSION,
    source_hash: batch.source_hash,
    decisions: batch.decisions,
    cutover_date: batch.cutover_date,
    validation_errors: batch.validation_errors,
    converter_notices: converterNotices,
    import_notices: importNotices,
    import_options: { teacherId, classStatus, schoolYear, alias },
    source_snapshot: snapshot,
  }
}

function mapSeatNumber(value, path, errors, notices) {
  if (value === null) {
    notices.push(issue('MISSING_SEAT_NUMBER', path))
    return null
  }
  const number = typeof value === 'string' && /^[0-9]+$/.test(value.trim())
    ? Number(value.trim())
    : value
  if (!Number.isInteger(number) || number < 1 || number > 999) {
    errors.push(issue('INVALID_SEAT_NUMBER', path, value))
    return null
  }
  return number
}

function warnExemptText(value, path, notices) {
  if (typeof value === 'string' && !hasLength(value, 0, 50)) {
    notices.push(issue('EXEMPT_RULE_TEXT_TOO_LONG', path, value))
  }
}

function expandLegacyRules({ raw, source_path: path }, errors, notices) {
  const { keywords = [], taskTypes = [] } = raw
  if (!Array.isArray(keywords) || !Array.isArray(taskTypes)) {
    errors.push(issue('INVALID_LEGACY_EXEMPT_RULES', path, raw))
    return []
  }
  // Match the keyword-major order of migrateExemptRules in src/utils/helpers.js.
  const rules = keywords.flatMap(keyword => taskTypes.map(taskType => ({ keyword, taskType })))
  notices.push(issue('LEGACY_EXEMPT_RULES_EXPANDED', path, rules.length))
  if (rules.length) {
    keywords.forEach((value, i) => warnExemptText(value, path + '/keywords/' + i, notices))
    taskTypes.forEach((value, i) => warnExemptText(value, path + '/taskTypes/' + i, notices))
  }
  return rules
}

function ruleIndex(row) {
  return Number(row.source_path.slice(row.source_path.lastIndexOf('/') + 1))
}

function mapExemptRules(rows, studentPath, errors, notices) {
  const path = studentPath + '/taskExemptRules'
  const rules = rows[0]?.source_path === path
    ? expandLegacyRules(rows[0], errors, notices)
    : [...rows].sort((a, b) => ruleIndex(a) - ruleIndex(b)).map(row => {
      const { keyword = null, taskType = null } = row.raw
      warnExemptText(keyword, row.source_path + '/keyword', notices)
      warnExemptText(taskType, row.source_path + '/taskType', notices)
      return { keyword, taskType }
    })
  if (rules.length > 50) notices.push(issue('TOO_MANY_EXEMPT_RULES', path, rules.length))
  return rules
}

function mapStudent(row, rules, errors, notices) {
  const { id, class_id, name, avatar, enrollment_status, source_path: path } = row
  const groupKey = row.group_key === 'unassigned' ? null : row.group_key

  if (typeof name !== 'string' || name.length === 0) {
    errors.push(issue('INVALID_STUDENT_NAME', path + '/name', name))
  } else if (!hasLength(name, 1, 100)) {
    notices.push(issue('STUDENT_NAME_TOO_LONG', path + '/name', name))
  }
  if (avatar !== null && !hasLength(avatar, 0, 200)) {
    errors.push(issue('INVALID_AVATAR', path + '/avatar', avatar))
  }
  if (groupKey !== null && !hasLength(groupKey, 0, 50)) {
    notices.push(issue('GROUP_KEY_TOO_LONG', path + '/group', groupKey))
  }
  if (!['enrolled', 'home_study'].includes(enrollment_status)) {
    errors.push(issue('INVALID_ENROLLMENT_STATUS', path + '/inactive', row.raw.inactive))
  }

  return {
    class_id,
    student_id: id,
    source_path: path,
    seat_number: mapSeatNumber(row.seat_number, path + '/number', errors, notices),
    name,
    avatar,
    group_key: groupKey,
    exempt_rules: mapExemptRules(rules, path, errors, notices),
    enrollment_status,
    rev: 1,
    last_op_id: null,
  }
}

function mapStudents(rows, errors, notices) {
  const byStudent = new Map()
  for (const rule of rows.exempt_rules) {
    const rules = byStudent.get(rule.student_id) ?? []
    rules.push(rule)
    byStudent.set(rule.student_id, rules)
  }
  return rows.students.map(row => mapStudent(row, byStudent.get(row.id) ?? [], errors, notices))
}

export function duplicateSeatIssue(seatNumber, studentPaths) {
  return issue('DUPLICATE_SEAT_NUMBER', '/data/students', {
    seat_number: seatNumber,
    student_paths: studentPaths,
  })
}

function findDuplicateSeatIssues(students) {
  const pathsByNumber = new Map()
  for (const row of students) {
    if (row.seat_number === null || !['enrolled', 'home_study'].includes(row.enrollment_status)) continue
    const paths = pathsByNumber.get(row.seat_number) ?? []
    paths.push(row.source_path)
    pathsByNumber.set(row.seat_number, paths)
  }
  return [...pathsByNumber]
    .filter(([, paths]) => paths.length > 1)
    .map(([number, paths]) => duplicateSeatIssue(number, paths))
}

function mapAccounts(students, rows) {
  const accounts = new Map(rows.accounts.map(row => [row.student_id, row]))
  return students.map(student => {
    const account = accounts.get(student.student_id)
    return {
      class_id: student.class_id,
      student_id: student.student_id,
      balance: account.balance,
      total_earned: account.total_earned,
      rev: 1,
      last_op_id: null,
    }
  })
}

export function planImport(converted, options = {}) {
  const { rows, report } = converted ?? {}
  options ??= {}
  const errors = []
  validateConverted(rows, report, errors)
  validateOptions(options, errors)
  const { mode = DEFAULT_IMPORT_MODE } = options
  if (!isImportMode(mode)) errors.push(issue('INVALID_IMPORT_MODE', '/options/mode', mode))

  const classId = rows?.classes?.[0]?.id ?? null
  const batch = rows?.migration_batches?.[0]
  if (batch && !validCutoverDate(batch.cutover_date)) {
    errors.push(issue('MISSING_RULE_EFFECTIVE_DATE', '/decisions/cutoverDate', batch.cutover_date))
  }
  const converterNotices = report?.notices ?? []
  const plan = {
    class_id: classId,
    batch_id: batch?.id ?? null,
    errors,
    notices: converterNotices,
  }
  if (errors.length) return plan

  const importNotices = []
  const classRow = mapClass(rows.classes[0], options, batch.cutover_date, errors, importNotices)
  const students = mapStudents(rows, errors, importNotices)
  errors.push(...findDuplicateSeatIssues(students))
  const accounts = mapAccounts(students, rows)
  const transactions = mapTransactions(rows.transactions, errors, importNotices)
  const settings = new Map(rows.settings_entries.map(row => [row.key, row]))
  return {
    ...plan,
    classRow,
    students,
    accounts,
    transactions,
    groups: mapGroups(rows.groups, importNotices),
    announcements: mapAnnouncements(rows.announcements, errors, importNotices),
    seating: mapSeating(classId, rows.settings_entries, rows.seats, errors),
    comments: mapComments(rows.comments, errors, importNotices),
    ...mapSchoolwork(rows, errors),
    effects: mapEffects(rows, mode, errors),
    ...mapRules(rows, settings, batch.cutover_date, errors),
    settings_entries: mapSettings(rows.classes[0], settings, errors),
    ...mapShop(rows, settings, errors),
    ...mapDuty(rows, settings, classId, errors),
    ownership: { class_id: classId, teacher_id: options.teacherId },
    notices: [...converterNotices, ...importNotices],
    batch: mapBatch(batch, rows.migration_sources[0].raw, converterNotices, importNotices, options),
  }
}

export function importResult(plan, status, errors = plan.errors, counts = {}) {
  return {
    status,
    batch_id: plan.batch_id,
    class_id: plan.class_id,
    errors,
    notices: plan.notices,
    counts,
  }
}
