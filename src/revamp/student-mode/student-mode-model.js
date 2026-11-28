import { PROPOSAL_ENTITY } from '../ops/schoolwork.definitions.js'

export const PROPOSAL_TYPE = 'submission.propose'
export const DEFAULT_INTENT = 'missing'
export const FAILURE_TEXT = '沒送成，請告訴老師'

const RESULTS = {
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

const intentText = Object.fromEntries(INTENTS)
const validProposal = new Set(['on_time', 'late', 'missing'])
const currentEnrollment = new Set(['enrolled', 'home_study'])
export const pairKey = ({ task_id, student_id }) => JSON.stringify([task_id, student_id])
export const sameScope = (left, right) => Boolean(left && right &&
  left.accountId === right.accountId && left.classId === right.classId)

export function todayTasks(rows, date) {
  return rows.filter(row => row.entity === 'task' && !row.incomplete &&
    row.value?.due_on === date && row.value.voided !== true)
    .sort((left, right) => (left.value.published_on ?? '').localeCompare(right.value.published_on ?? '') ||
      left.key.task_id.localeCompare(right.key.task_id))
    .map(row => ({ id: row.key.task_id, title: row.value.title }))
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

export function cardIndex(rows, queue, taskId) {
  const submissions = new Map()
  const predictions = new Map()
  const confirmed = new Map()
  const pending = new Map()
  for (const row of rows) {
    if (row.incomplete) continue
    if (row.entity === 'confirmation') {
      const value = row.value
      if (value?.task_id === taskId && value.kind === 'leader_proposal' &&
          value.status === 'pending' && validProposal.has(value.proposed_status)) {
        confirmed.set(value.student_id, value)
      }
    } else if (row.key.task_id === taskId) {
      if (row.entity === 'submission') submissions.set(row.key.student_id, row)
      if (row.entity === PROPOSAL_ENTITY) predictions.set(row.key.student_id, row.value)
    }
  }
  for (const operation of queue) {
    const payload = operation.payload
    if (operation.type === PROPOSAL_TYPE && payload.task_id === taskId) pending.set(payload.student_id, operation)
  }
  return { submissions, predictions, confirmed, pending }
}

const unavailable = { kind: 'unassigned', text: '沒有這份作業', icon: 'na' }
const waiting = { kind: 'waiting', text: '待收', icon: 'pend', canPropose: true }

export function cardState(index, studentId, current) {
  const row = index.submissions.get(studentId)
  const submission = current && (row?.rev ?? 0) < current.rev ? current.value : row?.value
  if (!submission?.assignment_active) return unavailable
  if (Object.hasOwn(RESULTS, submission.status)) {
    const [text, icon] = RESULTS[submission.status]
    return { kind: 'fixed', text, icon }
  }
  if (submission.status !== 'pending' && submission.status !== 'unknown') return unavailable

  const predicted = index.predictions.get(studentId)
  const latest = index.pending.get(studentId)
  if (latest && predicted?.op_id === latest.op_id) {
    return {
      kind: 'queued', icon: 'up', canPropose: true, canWithdraw: predicted.proposed_status !== null,
      text: pendingText(latest.payload.proposed_status),
    }
  }
  if (predicted) return waiting
  const proposal = index.confirmed.get(studentId)
  if (proposal) return {
    kind: 'sent', icon: 'prop', canPropose: true, canWithdraw: true,
    text: `已送老師：${intentText[proposal.proposed_status]}`,
  }
  return waiting
}

export function pendingText(intent) {
  return `已點${intentText[intent]}，還沒送出`
}

export function sendStatus(queue, summary, notCreated) {
  const count = queue.filter(operation => operation.type === PROPOSAL_TYPE).length
  if (notCreated) return { text: '這個班暫時不能點收，請交給老師', icon: 'warn' }
  if (!count) return { text: '都送出了', icon: 'ok' }
  if (summary.offline) return { text: '離線，連線後自動送出', icon: 'ex' }
  const blocked = summary.login || summary.pause || summary.stuck || summary.wait
  return {
    text: `還沒送出 ${count} 筆${blocked ? '，請交給老師' : ''}`, icon: blocked ? 'warn' : 'up',
  }
}

export function rejectionCard(record) {
  const alreadyRecorded = record.code === 'INVALID_TRANSITION' && record.operation.payload.proposed_status !== 'pending'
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
      !['pending', 'unknown', ...Object.keys(RESULTS)].includes(current.value.status)) return null
  return current
}
