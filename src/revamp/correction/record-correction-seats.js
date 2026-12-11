import { assignmentStatus, NOT_ASSIGNED } from '../read/task-assignments.js'
import { blockedCorrectionStudents, correctionRoster } from './correction-model.js'

const correctable = new Set(['pending', 'missing', 'on_time', 'late', 'makeup', 'unknown'])

function unavailableLabel(person, status, blocked) {
  if (status === 'exempt') return '免交'
  if (status === 'leave') return '請假'
  if (person.status === 'home_study') return '在家自學'
  if (blocked.has(person.id)) return '訂正中'
  if (status === NOT_ASSIGNED) return '沒指派'
  return ''
}

export function recordCorrectionSeats(rows, taskId, current) {
  const task = rows.find(row => row.entity === 'task' && row.key.task_id === taskId)
  let taskState = 'open'
  if (!task) taskState = 'missing'
  else if (task.value?.voided) taskState = 'voided'
  const available = taskState === 'open'
  const submissions = new Map(rows.filter(row => row.entity === 'submission' && row.key.task_id === taskId)
    .map(row => [row.key.student_id, row.value]))
  const blocked = blockedCorrectionStudents(rows, taskId)
  const preselected = new Set()
  const seats = correctionRoster(rows).map(person => {
    const status = assignmentStatus(task, person.id, submissions.get(person.id))
    const reason = unavailableLabel(person, status, blocked)
    const enrolled = person.status === 'enrolled'
    const eligible = available && current && enrolled && !reason && correctable.has(status)
    const unsubmitted = available && enrolled && !reason && (status === 'pending' || status === 'missing')
    if (eligible) preselected.add(person.id)
    return { ...person, eligible, label: unsubmitted ? '未交' : reason, unsubmitted }
  })
  return { seats, preselected, taskState }
}
