import { compareTaskOrder, taskName } from '../today/today-model.js'
import { ASSIGNMENT_LOADING, assignmentStatus, UNKNOWN_ASSIGNMENT } from '../read/task-assignments.js'

export const SUBMISSION_TYPE = 'submission.set_status'
export const DEFAULT_INTENT = 'missing'
export const FAILURE_TEXT = '沒送成，請告訴老師'

const RESULTS = {
  pending: ['待收', 'pend'],
  unknown: ['待收', 'pend'],
  on_time: ['準時', 'ok'],
  late: ['遲交', 'late'],
  missing: ['缺交', 'miss'],
  leave: ['請假', 'leave'],
  exempt: ['免交', 'ex'],
  makeup: ['補交', 're'],
}

export const INTENTS = [
  ['on_time', '準時'], ['late', '遲交'], ['missing', '缺交'], ['pending', '收回'],
]

const writable = new Set(['on_time', 'late', 'missing', 'pending', 'unknown'])
const currentEnrollment = new Set(['enrolled', 'home_study'])
export const pairKey = ({ task_id, student_id }) => JSON.stringify([task_id, student_id])
export const sameScope = (left, right) => Boolean(left && right &&
  left.accountId === right.accountId && left.classId === right.classId)

export function todayTasks(rows, date) {
  return rows.filter(row => row.entity === 'task' && !row.incomplete &&
    row.value?.due_on === date && row.value.voided !== true)
    .map(({ key, value }) => ({
      taskId: key.task_id, title: taskName(value),
      publishedOn: typeof value.published_on === 'string' ? value.published_on : '',
    }))
    .sort(compareTaskOrder)
    .map(({ taskId, title }) => ({ id: taskId, title }))
}

export function memberGroups(rows) {
  const groups = new Map(rows.filter(row => row.entity === 'group' && !row.incomplete && row.value?.name)
    .sort((left, right) => left.key.group_key.localeCompare(right.key.group_key))
    .map(row => [row.key.group_key, { id: row.key.group_key, name: row.value.name, members: [] }]))
  const ungrouped = { id: null, name: '沒分小隊', members: [] }
  const roster = rows.filter(row => row.entity === 'student' && !row.incomplete && currentEnrollment.has(row.value?.enrollment_status))
    .sort((left, right) => (left.value.seat_number ?? Infinity) - (right.value.seat_number ?? Infinity) ||
      left.key.student_id.localeCompare(right.key.student_id))
  for (const row of roster) {
    const { seat_number: seat, avatar, name, group_key: group } = row.value
    const team = groups.get(group) ?? ungrouped
    team.members.push({ id: row.key.student_id, seat, avatar, name })
  }
  return { teams: [...groups.values()], ungrouped }
}

export function cardIndex(rows, owned, taskId, bases = {}) {
  return {
    owned, bases, taskId,
    task: rows.find(row => row.entity === 'task' && row.key.task_id === taskId),
    submissions: new Map(rows.filter(row => row.entity === 'submission' && row.key.task_id === taskId)
      .map(row => [row.key.student_id, row])),
  }
}

const unavailable = { kind: 'unassigned', text: '沒有這份作業', icon: 'na' }
const loading = { kind: 'loading', text: ASSIGNMENT_LOADING, icon: 'na' }

export function cardState(index, studentId, current) {
  const row = index.submissions.get(studentId)
  const newer = current && (row?.rev ?? 0) < current.rev
  const submission = newer ? current.value : row?.value
  if (!submission?.assignment_active || !Object.hasOwn(RESULTS, submission.status)) {
    return assignmentStatus(index.task, studentId, submission) === UNKNOWN_ASSIGNMENT ? loading : unavailable
  }

  const { status } = submission
  const [text, icon] = RESULTS[status]
  const pending = !newer && row.pendingOperations?.at(-1)
  const owner = !newer && index.owned.has(pending?.op_id ?? row.last_op_id)
  const firstRev = index.bases[pairKey({ task_id: index.taskId, student_id: studentId })]
  const waiting = status === 'pending' || status === 'unknown'
  const eligible = !newer && !row.incomplete && pending?.status !== 'cancelling' && Number.isInteger(row.rev) && row.rev > 0
  return {
    status, rev: newer ? current.rev : row.rev, pendingOp: pending?.op_id ?? null,
    kind: pending ? 'queued' : waiting ? 'waiting' : 'fixed',
    text: pending ? pendingText(status) : text, icon: pending ? 'up' : icon,
    canMark: eligible && (owner ? writable.has(status) : waiting && !pending && (firstRev === undefined || row.rev <= firstRev)),
    canWithdraw: eligible && owner && writable.has(status) && !waiting,
  }
}

export function sameCardVersion(left, right) {
  return left.status === right.status && left.rev === right.rev && left.pendingOp === right.pendingOp
}

export function canRecord(card, intent) {
  return intent === 'pending' ? card.canWithdraw : card.canMark && card.status !== intent
}

export function pendingText(intent) {
  return RESULTS[intent][0] + '，待送'
}

export function sendStatus(queue, summary, notCreated, knownStudents) {
  if (notCreated) return { text: '這個班暫時不能點收，請交給老師', icon: 'warn' }
  if (!queue.length) return { text: '都送出了', icon: 'ok' }
  if (summary.offline) return { text: '離線，連線後自動送出', icon: 'ex' }
  const students = new Set()
  let unidentified = 0
  for (const operation of queue) {
    const student = operation.payload?.student_id
    if (knownStudents?.has(student)) students.add(student)
    else unidentified++
  }
  const blocked = summary.login || summary.pause || summary.stuck || summary.wait
  return { text: `還沒送出 ${students.size + unidentified} 位`, icon: blocked ? 'warn' : 'up' }
}

export function rejectionCard(record) {
  const alreadyRecorded = ['STALE_VERSION', 'STALE_STATE', 'INVALID_TRANSITION'].includes(record.code) &&
    receiptSubmission(record)?.value.assignment_active === true &&
    !['pending', 'unknown'].includes(record.current.value.status)
  return {
    kind: alreadyRecorded ? 'recorded' : 'rejected', icon: 'warn',
    text: alreadyRecorded ? '老師已經記過了' : FAILURE_TEXT,
  }
}

export function receiptSubmission(record) {
  const current = record.current
  // 只有能辨認版本及繳交欄位的 current 才可替換卡片的舊快照。
  if (!Number.isInteger(current?.rev) || current.rev < 1 ||
      typeof current.value?.assignment_active !== 'boolean' ||
      !Object.hasOwn(RESULTS, current.value.status)) return null
  return current
}
