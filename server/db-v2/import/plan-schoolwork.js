import { semesterAt, taipeiDay } from '../../migration/decisions.js'

const submissionStatuses = new Set(['pending', 'on_time', 'late', 'missing', 'leave', 'exempt', 'makeup'])

function nonemptyText(value) {
  return typeof value === 'string' && value.length > 0
}

function mapDay(row, column, sourceField, code, errors) {
  const value = row[column]
  const day = taipeiDay(value)
  if (day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) && !day.startsWith('0000-')) return day

  const taskSegment = row.source_path.lastIndexOf('/tasks/')
  const logPath = taskSegment === -1 ? row.source_path : row.source_path.slice(0, taskSegment)
  const path = row.raw[sourceField] == null ? logPath + '/date' : row.source_path + '/' + sourceField
  errors.push({ code, path, value })
  return null
}

function mapTasks(rows, taskIds, errors) {
  return rows.map(row => {
    const { id, class_id, title, task_type, semester, source_path: path } = row
    if (!nonemptyText(id)) {
      errors.push({ code: 'INVALID_TASK_ID', path: path + '/id', value: id })
    } else if (taskIds.has(id)) {
      errors.push({ code: 'DUPLICATE_TASK_KEY', path, value: id })
    }
    taskIds.add(id)

    if (!nonemptyText(title)) errors.push({ code: 'INVALID_TASK_TITLE', path: path + '/title', value: title })
    if (!nonemptyText(task_type)) errors.push({ code: 'INVALID_TASK_TYPE', path: path + '/type', value: task_type })

    const published_on = mapDay(row, 'published_on', 'createdAt', 'INVALID_TASK_PUBLISHED_ON', errors)
    const due_on = mapDay(row, 'due_on', 'dueDate', 'INVALID_TASK_DUE_ON', errors)
    if (!nonemptyText(semester) || (published_on !== null && semester !== semesterAt(published_on))) {
      errors.push({ code: 'INVALID_TASK_SEMESTER', path, value: semester })
    }

    return {
      class_id, task_id: id, title, task_type, page_text: null, published_on, due_on, semester,
      voided: false, rev: 1, last_op_id: null,
    }
  })
}

export function mapSchoolwork(rows, errors) {
  // The planner has already checked that every converted row belongs to the same class.
  const taskIds = new Set()
  const tasks = mapTasks(rows.tasks, taskIds, errors)
  const studentIds = new Set(rows.students.map(row => row.id))
  const submissionKeys = new Set()
  const submissions = rows.submissions.map(row => {
    const { class_id, task_id, student_id, status, source_path: path } = row
    if (!taskIds.has(task_id)) errors.push({ code: 'INVALID_SUBMISSION_TASK', path, value: task_id })
    if (!studentIds.has(student_id)) errors.push({ code: 'INVALID_SUBMISSION_STUDENT', path, value: student_id })
    if (!submissionStatuses.has(status)) errors.push({ code: 'INVALID_SUBMISSION_STATUS', path, value: status })

    const key = [task_id, student_id]
    const encodedKey = JSON.stringify(key)
    if (submissionKeys.has(encodedKey)) errors.push({ code: 'DUPLICATE_SUBMISSION_KEY', path, value: key })
    submissionKeys.add(encodedKey)

    return {
      class_id, task_id, student_id, status, rev: 1, basis_rev: 1, assignment_active: true,
      last_op_id: null, legacy_status_at_import: status,
    }
  })
  return { tasks, submissions }
}
