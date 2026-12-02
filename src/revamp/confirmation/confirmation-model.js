import { STATUSES } from '../checkin/checkin-model.js'
import { PROPOSAL_TYPE, pairKey } from '../student-mode/student-mode-model.js'
import { taskName } from '../today/today-model.js'

export const CONFIRM = 'confirmation.confirm'
export const REJECT = 'confirmation.reject'
export const MARK = 'submission.set_status'
const proposals = new Set(['on_time', 'late', 'missing'])
const awaiting = new Set(['pending', 'unknown'])
const enrollment = new Set(['enrolled', 'home_study'])

function lookup(rows, entity, key) {
  return new Map(rows.filter(row => row.entity === entity).map(row => [key(row.key), row]))
}

function complete(row) {
  return Boolean(!row?.incomplete && row?.value)
}

function leader(row) {
  return complete(row) && row.value.kind === 'leader_proposal' && proposals.has(row.value.proposed_status)
}

function later(left, right) {
  return (left.value.created_at ?? '').localeCompare(right.value.created_at ?? '') ||
    left.key.confirmation_id.localeCompare(right.key.confirmation_id)
}

function describeEntry(task, student, team) {
  if (![task, student].every(complete) ||
      (student.value.group_key != null && !complete(team)) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(task.value.due_on) ||
      !taskName(task.value) || !student.value.name || student.value.seat_number == null) return null
  return {
    teamId: team?.key.group_key ?? null, team: team?.value.name ?? '沒分小隊',
    seat: student.value.seat_number, name: student.value.name, title: taskName(task.value), due: task.value.due_on,
  }
}

export function buildConfirmationModel({ rows, queue }) {
  const students = lookup(rows, 'student', key => key.student_id)
  const tasks = lookup(rows, 'task', key => key.task_id)
  const groups = lookup(rows, 'group', key => key.group_key)
  const submissions = lookup(rows, 'submission', pairKey)
  const confirmations = lookup(rows, 'confirmation', key => key.confirmation_id)
  const pending = new Map()
  const queued = new Map()
  const decisions = new Map()
  let needsRead = false

  for (const row of confirmations.values()) {
    if (row.incomplete) needsRead = true
    if (!leader(row) || row.value.status !== 'pending') continue
    const key = pairKey(row.value)
    const previous = pending.get(key)
    if (!previous || later(row, previous) > 0) pending.set(key, row)
  }
  for (const operation of queue) {
    const { type, payload } = operation
    if (type === PROPOSAL_TYPE) queued.set(pairKey(payload), operation)
    if (type === MARK) decisions.set(pairKey(payload), operation)
    if (type === CONFIRM || type === REJECT) {
      const proposal = confirmations.get(payload.confirmation_id)
      if (leader(proposal)) decisions.set(pairKey(proposal.value), operation)
    }
  }

  const entries = []
  for (const key of new Set([...pending.keys(), ...queued.keys()])) {
    const proposal = pending.get(key)
    const local = queued.get(key)
    const { task_id, student_id } = local?.payload ?? proposal.value
    const submission = submissions.get(key)
    const task = tasks.get(task_id)
    const student = students.get(student_id)
    const team = groups.get(student?.value?.group_key)
    const details = describeEntry(task, student, team)
    if (!complete(submission) || !details) {
      needsRead = true
      continue
    }
    if (!submission.value.assignment_active || !awaiting.has(submission.value.status) ||
        task.value.voided === true || !enrollment.has(student.value.enrollment_status)) continue

    const decision = decisions.get(key)
    const id = local?.op_id ?? proposal.key.confirmation_id
    entries.push({
      id, key, task_id, student_id,
      proposalRev: local ? null : proposal.rev,
      submissionRev: submission.rev, mark: submission.value.status,
      ...details,
      proposed: local?.payload.proposed_status ?? proposal.value.proposed_status,
      pending: Boolean(local || decision), decision: decision?.op_id,
    })
  }
  return { entries, count: entries.filter(entry => !entry.pending).length, needsRead, confirmations, submissions, pending, queued, decisions }
}

export function linkConfirmation(record, rows) {
  const operation = record.operation
  const payload = operation?.payload
  if (record.code !== 'STALE_STATE' || operation?.type !== MARK ||
      payload?.only_if_no_proposal !== true || payload.status !== 'on_time') return null
  const id = record.current?.proposal?.confirmation_id
  if (typeof id !== 'string' || !id) return null
  const row = rows.find(row => row.key.confirmation_id === id)
  if (!leader(row) || pairKey(row.value) !== pairKey(payload)) return null
  const { task_id, student_id } = payload
  return { id, task_id, student_id }
}

export function confirmationSource(record, entities, members) {
  const confirmations = entities.confirmation ?? []
  const source = linkConfirmation(record, confirmations)
  if (!source) return null
  const { id, task_id, student_id } = source
  const student = entities.student.find(row => row.key.student_id === student_id)
  const task = entities.task.find(row => row.key.task_id === task_id)
  const team = entities.group?.find(row => row.key.group_key === student?.value?.group_key)
  const details = describeEntry(task, student, team)
  if (!details) return null
  const linkedMembers = members.filter(member => linkConfirmation(member, confirmations)?.id === id)
  return { ...source, members: linkedMembers, entry: { id, task_id, student_id, ...details } }
}

export function resolutionOf(model, source, processedOperation) {
  if (!source) return null
  const row = model.confirmations.get(source.id)
  const key = pairKey(source)
  if (!leader(row) || pairKey(row.value) !== key || model.pending.has(key) ||
      model.queued.has(key) || model.decisions.has(key)) return null
  const { status, processed_op_id, proposed_status } = row.value
  if (!processed_op_id) return null
  if (status === 'confirmed' || status === 'rejected') return { status, proposed: proposed_status, opId: processed_op_id }
  if (status !== 'superseded') return null
  // 讀回的繳交列沒有 last_op_id。操作流可核對取代提議的是同一位學生的直接改記。
  const recorded = processedOperation?.op_id === processed_op_id && processedOperation.type === MARK &&
    processedOperation.payload && pairKey(processedOperation.payload) === key &&
    Object.hasOwn(STATUSES, processedOperation.payload.status)
  if (recorded) return { status, mark: processedOperation.payload.status, opId: processed_op_id }
  const submission = model.submissions.get(key)
  if (complete(submission) && submission.last_op_id === processed_op_id &&
      submission.value.assignment_active && Object.hasOwn(STATUSES, submission.value.status)) {
    return { status, mark: submission.value.status, opId: processed_op_id }
  }
  return null
}

export function sameDecisionEntry(left, right) {
  return right && !right.pending && left.id === right.id && left.key === right.key &&
    left.proposalRev === right.proposalRev && left.submissionRev === right.submissionRev &&
    left.proposed === right.proposed && left.mark === right.mark &&
    left.teamId === right.teamId && left.due === right.due
}

export function confirmationError(code) {
  switch (code) {
    case 'CONFIRMATION_NOT_PENDING': return '這筆提議已經處理，請查看目前的紀錄'
    case 'NOT_FOUND': return '找不到原資料'
    case 'ENTITY_INACTIVE': return '這筆資料已停用'
    case 'STALE_STATE':
    case 'INVALID_TRANSITION': return '繳交狀態已變更，請重新查看'
    case 'LEGACY_EFFECT_UNRESOLVED': return '這筆作業有尚未處理的舊扣分。'
    default: return '讀不到待確認資料，請再試一次'
  }
}
