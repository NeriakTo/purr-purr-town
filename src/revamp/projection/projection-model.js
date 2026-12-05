import { nextDay, taskName } from '../today/today-model.js'
import { assignmentCoverage } from '../read/task-assignments.js'

const names = new Intl.Collator('zh-Hant-TW')
const compare = (left, right) => left < right ? -1 : Number(left > right)

function isCalendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function partialAssigneeCount(students, task, submissions) {
  const evidence = task.assignmentEvidence
  if (evidence?.publishForClass || (!evidence?.assignees && !evidence?.receipt)) return null
  if (evidence.assignees && students.every(row =>
    row.value?.enrollment_status !== 'enrolled' || evidence.assignees.has(row.key.student_id),
  )) return null
  const coverage = assignmentCoverage(students, task, submissions)
  return coverage && !coverage.all ? coverage.count : null
}

export function buildProjection(rows, today) {
  const next = nextDay(today)
  const students = []
  const submissions = new Map()
  for (const row of rows) {
    if (row.entity === 'student') students.push(row)
    if (row.entity === 'submission') {
      const taskId = row.key?.task_id
      if (!submissions.has(taskId)) submissions.set(taskId, [])
      submissions.get(taskId).push(row)
    }
  }
  const active = []
  for (const task of rows) {
    const { entity, key, value } = task
    if (entity !== 'task' || !key?.task_id || !value || value.voided === true) continue
    const { due_on: due, published_on: published } = value
    if (!isCalendarDay(due) || due < next) continue
    const [, month, day] = due.split('-')
    active.push({
      id: key.task_id, due, dueLabel: Number(month) + '/' + Number(day), title: taskName(value),
      published: typeof published === 'string' ? published : '',
      partialAssigneeCount: partialAssigneeCount(students, task, submissions.get(key.task_id) ?? []),
    })
  }
  active.sort((left, right) => compare(left.due, right.due) || compare(left.published, right.published) ||
    names.compare(left.title, right.title) || compare(left.id, right.id))
  return {
    tomorrow: active.filter(item => item.due === next),
    later: active.filter(item => item.due > next),
  }
}
