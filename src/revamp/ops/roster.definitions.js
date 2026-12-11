import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { listOperationsInTransaction } from '../storage/queue-storage.js'
import { definitions as classroomDefinitions } from './classroom.definitions.js'
import { buildProjectors, noTargets } from './registry.js'
import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

const CLASS_STATUSES = new Set(['active', 'archived'])
const ENROLLMENT_STATUSES = new Set(['enrolled', 'home_study', 'transferred', 'archived'])
const OCCUPYING_STATUSES = new Set(['enrolled', 'home_study'])

export function occupiesRoster(student) {
  return OCCUPYING_STATUSES.has(student?.enrollment_status)
}

export function occupiesSeat(student, seat) {
  return student?.seat_number === seat && occupiesRoster(student)
}

function classTarget(class_id) {
  return { entity: 'class', key: { class_id } }
}

function studentTarget(student_id) {
  return { entity: 'student', key: { student_id } }
}

function prepareClassChange(classId, payload) {
  requireId(classId, 'class_id')
  const target = classTarget(classId)
  // 建立當下的目標描述拿不到班級編號，由準備結果提供版本目標與目標列。
  return { classId, payload, expect: 'auto', expectTarget: target, targets: [target] }
}

function prepareClassInfo({ class_id, name, alias, teacher_name, school_year }) {
  requireText(name, 'name', 1, 100)
  if (!name.trim()) throw new InvalidOperationInput('name', '班名不能空白')
  requireText(alias, 'alias', 0, 100)
  requireText(teacher_name, 'teacher_name', 0, 100)
  requireText(school_year, 'school_year', 1, 20)
  return prepareClassChange(class_id, { name, alias, teacher_name, school_year })
}

function prepareClassStatus({ class_id, status, class_rev }) {
  if (!CLASS_STATUSES.has(status)) throw new InvalidOperationInput('status', '班級狀態不合法')
  if (class_rev !== undefined && (!Number.isSafeInteger(class_rev) || class_rev <= 0)) {
    throw new InvalidOperationInput('class_rev', '班級版本不合法')
  }
  return { ...prepareClassChange(class_id, { status }), classStatusRevision: class_rev }
}

function requireSeatNumber(seatNumber) {
  if (!Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 999) {
    throw new InvalidOperationInput('seat_number', '座號須為 1 到 999 的整數')
  }
}

function prepareStudentAdd({ name, seat_number, group_key }, { randomUUID }) {
  requireText(name, 'name', 1, 100)
  requireSeatNumber(seat_number)
  if (group_key != null) requireText(group_key, 'group_key', 1, 50)
  const student_id = newEntityId(randomUUID, 'student_id')
  const payload = { student_id, seat_number, name }
  if (group_key !== undefined) payload.group_key = group_key
  return { payload }
}

function prepareStudentProfile({ student_id, name, seat_number, avatar }) {
  requireId(student_id, 'student_id')
  if (name === undefined && seat_number === undefined && avatar === undefined) {
    throw new InvalidOperationInput('input', '姓名、座號或頭像至少須提供一項')
  }
  const payload = { student_id }
  if (name !== undefined) {
    requireText(name, 'name', 1, 100)
    payload.name = name
  }
  if (seat_number !== undefined) {
    requireSeatNumber(seat_number)
    payload.seat_number = seat_number
  }
  if (avatar !== undefined) {
    if (avatar !== null) requireText(avatar, 'avatar', 0, 200)
    payload.avatar = avatar
  }
  return { payload, expect: 'auto' }
}

function prepareStudentEnrollment({ student_id, enrollment_status }) {
  requireId(student_id, 'student_id')
  if (!ENROLLMENT_STATUSES.has(enrollment_status)) {
    throw new InvalidOperationInput('enrollment_status', '在學狀態不合法')
  }
  return { payload: { student_id, enrollment_status }, expect: 'auto' }
}

function prepareStudentExemptions({ student_id, rules }) {
  requireId(student_id, 'student_id')
  if (!Array.isArray(rules) || rules.length > 50) {
    throw new InvalidOperationInput('rules', '免交規則須為最多 50 項的陣列')
  }
  const validatedRules = []
  for (const rule of rules) {
    const keys = rule && typeof rule === 'object' ? Object.keys(rule) : []
    if (!keys.includes('keyword') || !keys.includes('taskType') || keys.length !== 2 || Array.isArray(rule)) {
      throw new InvalidOperationInput('rules', '每項免交規則只能包含關鍵字與作業類型')
    }
    const { keyword, taskType } = rule
    requireText(keyword, 'rules', 1, 50)
    requireText(taskType, 'rules', 1, 50)
    validatedRules.push({ keyword, taskType })
  }
  return { payload: { student_id, rules: validatedRules }, expect: 'auto' }
}

function prepareStudentExemptSubjects({ student_id, subjects }) {
  requireId(student_id, 'student_id')
  if (!Array.isArray(subjects) || subjects.length > 50 || new Set(subjects).size !== subjects.length) {
    throw new InvalidOperationInput('subjects', '不用交的科目須為最多 50 項且不重複的陣列')
  }
  for (const subject of subjects) requireText(subject, 'subjects', 1, 50)
  return { payload: { student_id, subjects: [...subjects] }, expect: 'auto' }
}

function describeClassChange({ classId }) {
  if (typeof classId !== 'string' || !classId.length) return noTargets()
  const target = classTarget(classId)
  return { expectTarget: target, targets: [target], subject: target }
}

function describeStudentAdd({ payload: { student_id } }) {
  const target = studentTarget(student_id)
  return { targets: [target], subject: target }
}

function describeStudentChange({ payload: { student_id } }) {
  const target = studentTarget(student_id)
  return { expectTarget: target, targets: [target], subject: target }
}

function projectChange(target, value, readValue) {
  return readValue(target.entity, target.key) ? [{ ...target, value }] : null
}

function projectClassChange({ classId, payload }, readValue) {
  return projectChange(classTarget(classId), payload, readValue)
}

function projectStudentAdd({ payload: { student_id, seat_number, name, group_key = null } }, readValue) {
  const { entity, key } = studentTarget(student_id)
  const rows = []
  if (!readValue(entity, key)) {
    rows.push({
      entity, key,
      value: { name, seat_number, group_key, enrollment_status: 'enrolled', avatar: null, exempt_rules: [], exempt_subjects: [] },
    })
  }
  if (!readValue('account', key)) {
    rows.push({ entity: 'account', key, value: { balance: 0, total_earned: 0 } })
  }
  return rows
}

function projectStudentChange({ payload: { student_id, ...fields } }, readValue) {
  return projectChange(studentTarget(student_id), fields, readValue)
}

function projectStudentExemptions({ payload: { student_id, rules } }, readValue) {
  return projectChange(studentTarget(student_id), { exempt_rules: rules }, readValue)
}

function projectStudentExemptSubjects({ payload: { student_id, subjects } }, readValue) {
  return projectChange(studentTarget(student_id), { exempt_subjects: subjects }, readValue)
}

async function checkSeat(tx, scope, { student_id, seat_number }, editing) {
  if (seat_number === undefined) return
  const [confirmed, operations] = await Promise.all([
    listConfirmedRowsInTransaction(tx, scope),
    listOperationsInTransaction(tx, scope),
  ])
  const { rows } = projectRows(confirmed, operations, rosterProjectors)
  const students = rows.filter(row => row.entity === 'student')
  if (editing) {
    const current = students.find(row => row.key.student_id === student_id)?.value
    if (!OCCUPYING_STATUSES.has(current?.enrollment_status) || seat_number === current.seat_number) return
  }
  const occupant = students.find(({ key, value }) =>
    key.student_id !== student_id && occupiesSeat(value, seat_number))
  if (occupant) return { kind: 'seat_taken', studentId: occupant.key.student_id }
}

export const definitions = [{
  type: 'class.update_info',
  prepare: prepareClassInfo,
  project: projectClassChange,
  describeTargets: describeClassChange,
  requiresConnection: false,
}, {
  type: 'class.set_status',
  prepare: prepareClassStatus,
  project: projectClassChange,
  describeTargets: describeClassChange,
  requiresConnection: false,
}, {
  type: 'student.add',
  prepare: prepareStudentAdd,
  project: projectStudentAdd,
  describeTargets: describeStudentAdd,
  requiresConnection: false,
  checkInTransaction: checkSeat,
}, {
  type: 'student.update_profile',
  prepare: prepareStudentProfile,
  project: projectStudentChange,
  describeTargets: describeStudentChange,
  requiresConnection: false,
  checkInTransaction: (tx, scope, payload) => checkSeat(tx, scope, payload, true),
}, {
  type: 'student.set_enrollment',
  prepare: prepareStudentEnrollment,
  project: projectStudentChange,
  describeTargets: describeStudentChange,
  requiresConnection: false,
}, {
  type: 'student.set_exempt_rules',
  prepare: prepareStudentExemptions,
  project: projectStudentExemptions,
  describeTargets: describeStudentChange,
  requiresConnection: false,
}, {
  type: 'student.set_exempt_subjects',
  prepare: prepareStudentExemptSubjects,
  project: projectStudentExemptSubjects,
  describeTargets: describeStudentChange,
  requiresConnection: false,
}]

const rosterProjectors = buildProjectors([...classroomDefinitions, ...definitions])
