import { saveClassStateInTransaction } from '../storage/queue-storage.js'
import { noTargets } from './registry.js'
import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

function prepareClass(input, { randomUUID }) {
  const { school_year, name, teacher_name, alias, student_count, inherit_from_class_id } = input
  requireText(name, 'name', 1, 100)
  if (!name.trim()) throw new InvalidOperationInput('name', '班名不能空白')
  requireText(teacher_name, 'teacher_name', 0, 100)
  requireText(alias, 'alias', 0, 100)
  requireText(school_year, 'school_year', 1, 20)
  if (!Number.isInteger(student_count) || student_count < 0 || student_count > 100) {
    throw new InvalidOperationInput('student_count', '學生人數須為 0 到 100 的整數')
  }
  if (inherit_from_class_id != null) requireId(inherit_from_class_id, 'inherit_from_class_id')

  const class_id = newEntityId(randomUUID, 'class_id')
  const student_ids = Array.from({ length: student_count }, () => newEntityId(randomUUID, 'student_ids'))
  if (new Set([class_id, ...student_ids]).size !== student_count + 1) {
    throw new InvalidOperationInput('student_ids', '產生的班級及學生編號須各自不同')
  }
  const payload = { class_id, school_year, name, teacher_name, alias, student_count, student_ids }
  if (inherit_from_class_id != null) payload.inherit_from_class_id = inherit_from_class_id
  return { classId: class_id, payload }
}

function projectClass({ payload }, readValue) {
  const { class_id, name, alias, teacher_name, school_year, student_ids } = payload
  const classKey = { class_id }
  const rows = []
  if (!readValue('class', classKey)) {
    rows.push({
      entity: 'class', key: classKey,
      value: { name, alias, teacher_name, school_year, status: 'active', cutover_date: null },
    })
  }
  for (const [index, student_id] of student_ids.entries()) {
    const key = { student_id }
    if (!readValue('student', key)) {
      rows.push({
        entity: 'student', key,
        value: {
          seat_number: index + 1, name: (index + 1) + '號村民', group_key: null,
          enrollment_status: 'enrolled', avatar: null, exempt_rules: [],
        },
      })
    }
    if (!readValue('account', key)) {
      rows.push({ entity: 'account', key, value: { balance: 0, total_earned: 0 } })
    }
  }
  return rows
}

export const definitions = [{
  type: 'class.create',
  prepare: prepareClass,
  project: projectClass,
  describeTargets: noTargets,
  requiresConnection: false,
  afterSaveInTransaction: (tx, scope, operation) =>
    saveClassStateInTransaction(tx, scope, { createOpId: operation.op_id }),
}]
