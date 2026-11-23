import { noTargets } from './registry.js'
import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

function requireCalendarDay(value, field) {
  if (typeof value === 'string' && value.length === 10 && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)
      && !value.startsWith('0000-')) {
    const day = new Date(value)
    if (Number.isFinite(day.getTime()) && day.toISOString().startsWith(value)) return
  }
  throw new InvalidOperationInput(field, '須填寫有效的西元日期，格式為 YYYY-MM-DD')
}

function requireTaskText(value, field, min, message) {
  try {
    requireText(value, field, min, Infinity)
  } catch (error) {
    if (!(error instanceof InvalidOperationInput)) throw error
    throw new InvalidOperationInput(field, message)
  }
}

function taskFields({ title, task_type, page_text, due_on }, required) {
  const fields = {}
  if (required || title !== undefined) {
    requireTaskText(title, 'title', 1, '標題須為有效的非空字串')
    fields.title = title
  }
  if (required || task_type !== undefined) {
    requireTaskText(task_type, 'task_type', 1, '作業類型須為有效的非空字串')
    fields.task_type = task_type
  }
  if (page_text !== undefined) {
    if (page_text !== null) requireTaskText(page_text, 'page_text', 0, '頁碼須為有效字串或 null')
    fields.page_text = page_text
  }
  if (required || due_on !== undefined) {
    requireCalendarDay(due_on, 'due_on')
    fields.due_on = due_on
  }
  return fields
}

function prepareCreate(input, { randomUUID }) {
  const { published_on, assignee_ids } = input
  const fields = taskFields(input, true)
  requireCalendarDay(published_on, 'published_on')
  if (assignee_ids !== undefined && !Array.isArray(assignee_ids)) {
    throw new InvalidOperationInput('assignee_ids', '指派名單須為學生編號陣列')
  }
  if (!assignee_ids?.length) {
    throw new InvalidOperationInput('assignee_ids', '至少要指派一位學生')
  }
  const assignees = [...assignee_ids]
  for (const studentId of assignees) requireId(studentId, 'assignee_ids')
  if (new Set(assignees).size !== assignees.length) {
    throw new InvalidOperationInput('assignee_ids', '指派名單不能有重複的學生')
  }
  const task_id = newEntityId(randomUUID, 'task_id')
  return { payload: { task_id, ...fields, published_on, assignee_ids: assignees } }
}

function prepareUpdate(input) {
  const { task_id } = input
  requireId(task_id, 'task_id')
  const fields = taskFields(input, false)
  if (Object.keys(fields).length === 0) {
    throw new InvalidOperationInput('payload', '至少要填寫一項可修改的作業欄位')
  }
  return { payload: { task_id, ...fields }, expect: 'auto' }
}

function prepareVoid({ task_id, reverse_effects }) {
  requireId(task_id, 'task_id')
  if (typeof reverse_effects !== 'boolean') {
    throw new InvalidOperationInput('reverse_effects', '沖回點數須明確指定 true 或 false')
  }
  return { payload: { task_id, reverse_effects }, expect: 'auto' }
}

function prepareRestore({ task_id }) {
  requireId(task_id, 'task_id')
  return { payload: { task_id }, expect: 'auto' }
}

function taskTarget(task_id) {
  return { entity: 'task', key: { task_id } }
}

function submissionTarget(task_id, student_id) {
  return { entity: 'submission', key: { task_id, student_id } }
}

function describeCreate({ payload }) {
  if (typeof payload?.task_id !== 'string' || !Array.isArray(payload.assignee_ids)) return noTargets()
  const { task_id, assignee_ids } = payload
  const subject = taskTarget(task_id)
  return { subject, targets: [subject, ...assignee_ids.map(student_id => submissionTarget(task_id, student_id))] }
}

function describeTask({ payload }) {
  if (typeof payload?.task_id !== 'string') return noTargets()
  const subject = taskTarget(payload.task_id)
  return { subject, expectTarget: subject, targets: [subject] }
}

function semesterAt(publishedOn) {
  const year = Number(publishedOn.slice(0, 4))
  const month = Number(publishedOn.slice(5, 7))
  const schoolYear = year - 1911 - Number(month < 8)
  return schoolYear + (month >= 2 && month <= 7 ? '-2' : '-1')
}

function isExempt(exemptRules, taskType, title) {
  return exemptRules?.some(rule =>
    typeof rule?.keyword === 'string' && rule.keyword !== '' && rule.taskType === taskType
      && title.includes(rule.keyword.toLowerCase()),
  ) ?? false
}

function projectCreate({ payload }, readValue) {
  const { task_id, title, task_type, page_text = null, published_on, due_on, assignee_ids } = payload
  const task = taskTarget(task_id)
  const rows = []
  if (readValue(task.entity, task.key) === undefined) {
    rows.push({
      ...task,
      value: { title, task_type, page_text, published_on, due_on, semester: semesterAt(published_on), voided: false },
    })
  }
  const lowerTitle = title.toLowerCase()
  for (const student_id of assignee_ids) {
    const submission = submissionTarget(task_id, student_id)
    if (readValue(submission.entity, submission.key) !== undefined) continue
    const student = readValue('student', { student_id })
    const status = isExempt(student?.exempt_rules, task_type, lowerTitle) ? 'exempt' : 'pending'
    rows.push({ ...submission, value: { assignment_active: true, status } })
  }
  return rows
}

function projectTask(task_id, value, readValue) {
  const target = taskTarget(task_id)
  if (readValue(target.entity, target.key) === undefined) return null
  return [{ ...target, value }]
}

export function defaultTaskAssigneeIds(studentRows) {
  return studentRows
    .filter(row => row.entity === 'student' && row.value.enrollment_status === 'enrolled')
    .sort((left, right) => {
      const leftSeat = left.value.seat_number ?? Infinity
      const rightSeat = right.value.seat_number ?? Infinity
      if (leftSeat !== rightSeat) return leftSeat - rightSeat
      if (left.key.student_id === right.key.student_id) return 0
      return left.key.student_id < right.key.student_id ? -1 : 1
    })
    .map(row => row.key.student_id)
}

export const definitions = [{
  type: 'task.create',
  prepare: prepareCreate,
  project: projectCreate,
  describeTargets: describeCreate,
  requiresConnection: false,
}, {
  type: 'task.update',
  prepare: prepareUpdate,
  project: ({ payload: { task_id, ...fields } }, readValue) => projectTask(task_id, fields, readValue),
  describeTargets: describeTask,
  requiresConnection: false,
}, {
  type: 'task.void',
  prepare: prepareVoid,
  project: ({ payload: { task_id } }, readValue) => projectTask(task_id, { voided: true }, readValue),
  describeTargets: describeTask,
  requiresConnection: false,
}, {
  type: 'task.restore',
  prepare: prepareRestore,
  project: ({ payload: { task_id } }, readValue) => projectTask(task_id, { voided: false }, readValue),
  describeTargets: describeTask,
  requiresConnection: false,
}]
