import { PROPOSAL_ENTITY } from '../ops/schoolwork.definitions.js'
import { buildPlaza } from '../plaza/plaza-model.js'
import { taskName } from '../today/today-model.js'

export const DEFAULT_MARK = 'missing'
export const MARKS = ['missing', 'late', 'leave']
export const STATUSES = {
  pending: ['待收', 'pend'], on_time: ['準時', 'ok'], late: ['遲交', 'late'],
  missing: ['缺交', 'miss'], leave: ['請假', 'leave'], exempt: ['免交', 'ex'],
  makeup: ['補交', 're'], unavailable: ['沒有這份作業', 'na'],
}

export const SKIP_REASONS = {
  PROPOSAL_PENDING: '學生點收待確認',
  REVISION_UNVERIFIABLE: '無法核對繳交狀態版次',
  CHANGED_DURING_CHECKIN: '點收時已被別處修改',
}

export const meaningfulCheckinDraft = draft => Boolean(draft &&
  (draft.marks.size || draft.excludedGroups.size || draft.changes.size || draft.choice !== DEFAULT_MARK))

export function checkinTaskAvailability(rows, taskId) {
  const submissions = rows.filter(row => row.entity === 'submission' && row.key.task_id === taskId)
  const students = rows.filter(row => row.entity === 'student')
  const active = new Set(students.filter(row => !row.incomplete &&
    ['enrolled', 'home_study'].includes(row.value.enrollment_status)).map(row => row.key.student_id))
  return {
    canMark: submissions.some(row => !row.incomplete && row.value.assignment_active === true &&
      row.value.status === 'pending' && active.has(row.key.student_id)),
    hasRows: students.length > 0 && students.every(row => !row.incomplete) &&
      submissions.some(row => !row.incomplete) &&
      submissions.every(row => !row.incomplete),
  }
}

const pendingId = row => row?.pendingOperations?.at(-1)?.op_id
const revision = row => [row?.rev ?? 0, pendingId(row) ?? null]
const proposalStatuses = new Set(['on_time', 'late', 'missing'])

function proposalOf(projected, confirmed) {
  if (projected) {
    const { proposed_status: status, op_id: id } = projected.value
    return { status: proposalStatuses.has(status) ? status : null, version: [id, pendingId(projected)] }
  }
  if (!confirmed) return { status: null, version: null }
  const status = confirmed.value.proposed_status
  return {
    status: proposalStatuses.has(status) ? status : null,
    version: [confirmed.key.confirmation_id, confirmed.rev],
  }
}

function penaltyFor(rows, event) {
  const rules = rows.filter(row => row.entity === 'rule' && !row.incomplete &&
    row.value.kind === 'event' && row.value.event === event && row.value.disabled === false)
  const rule = rules.length === 1 ? rules[0] : null
  const amount = rule?.value.amount
  return Number.isSafeInteger(rule?.rev) && rule.rev > 0 && Number.isSafeInteger(amount) &&
    (amount < 0 || (event === 'submission.late' && amount === 0))
    ? { amount: Math.abs(amount), version: [rule.key.rule_id, rule.rev] }
    : null
}

export function checkinModel(rows, taskId, date) {
  const task = rows.find(row => row.entity === 'task' && row.key.task_id === taskId && !row.incomplete)
  const availability = !task || task.value.due_on !== date ? 'unavailable' : task.value.voided ? 'voided' : 'open'
  const submissions = new Map()
  const proposals = new Map()
  const confirmations = new Map()
  for (const row of rows) {
    if (row.incomplete) continue
    if (row.entity === 'confirmation' && row.value.task_id === taskId &&
        row.value.kind === 'leader_proposal' && row.value.status === 'pending') {
      confirmations.set(row.value.student_id, row)
    }
    if (row.key.task_id !== taskId) continue
    if (row.entity === 'submission') submissions.set(row.key.student_id, row)
    if (row.entity === PROPOSAL_ENTITY) proposals.set(row.key.student_id, row)
  }

  const people = rows.filter(row => row.entity === 'student' && !row.incomplete &&
    ['enrolled', 'home_study'].includes(row.value.enrollment_status)).map(row => {
    const id = row.key.student_id
    const { name, seat_number: seat, avatar, group_key: group, enrollment_status: enrollment } = row.value
    const submission = submissions.get(id)
    const proposal = proposalOf(proposals.get(id), confirmations.get(id))
    const active = submission?.value.assignment_active === true
    const rawStatus = submission?.value.status
    const status = active && Object.hasOwn(STATUSES, rawStatus) ? rawStatus : 'unavailable'
    const groupId = enrollment === 'enrolled' && group ? group : null
    return {
      id, name, seat, avatar, groupId, status, proposal: proposal.status,
      title: seat == null ? name : `${seat}號 ${name}`,
      queued: Boolean(pendingId(submission) || pendingId(proposals.get(id))),
      expect: pendingId(submission) ? { after_op: pendingId(submission) } : { rev: submission?.rev ?? 0 },
      version: JSON.stringify([revision(submission), status, proposal.status, proposal.version, enrollment, groupId]),
    }
  }).sort((a, b) => (a.seat ?? Infinity) - (b.seat ?? Infinity) || a.id.localeCompare(b.id))

  const penalty = penaltyFor(rows, 'submission.missing')
  const latePenalty = penaltyFor(rows, 'submission.late')

  const groups = new Map(buildPlaza({ rows: rows.filter(row => !row.incomplete), date }).squads.map(squad => [squad.code, squad]))
  return {
    availability, taskId, date, title: taskName(task?.value), people, groups, penalty, latePenalty,
    version: JSON.stringify([availability, revision(task), penalty, latePenalty, people.map(person => [person.id, person.version])]),
  }
}

function personVersions(model) {
  return new Map(model.people.map(({ id, version, name, status, proposal }) => [id, { version, name, status, proposal }]))
}

export function newDraft(model) {
  return {
    date: model.date, choice: DEFAULT_MARK, marks: new Map(), excludedGroups: new Set(),
    versions: personVersions(model), changes: new Map(),
  }
}

export function reconcileDraft(draft, model) {
  if (model.availability !== 'open') return draft
  const versions = personVersions(model)
  const changed = versions.size !== draft.versions.size ||
    [...versions].some(([id, value]) => value.version !== draft.versions.get(id)?.version)
  if (!changed) return draft
  const marks = new Map(draft.marks)
  const changes = new Map(draft.changes)
  for (const [id, before] of draft.versions) {
    const after = versions.get(id)
    if (before.version === after?.version) continue
    if (before.status === 'pending' || marks.has(id) || after?.status === 'pending') {
      changes.set(id, { before, after, removedMark: marks.has(id) })
      marks.delete(id)
    }
  }
  for (const [id, after] of versions) {
    if (!draft.versions.has(id) && after.status === 'pending') changes.set(id, { before: null, after, removedMark: false })
  }
  return { ...draft, versions, marks, changes }
}

export function planCheckin(model, draft, localVersions) {
  const items = []
  const skipped = []
  const retained = new Map()
  const marked = new Map()
  let automatic = 0
  let proposals = 0
  let estimatedDeduction = 0
  if (model.availability !== 'open') return { items, skipped, automatic, proposals, retained, marked, estimatedDeduction }
  for (const person of model.people) {
    const { id: studentId, name, seat, status, proposal, expect } = person
    const mark = draft.marks.get(studentId)
    const included = !draft.excludedGroups.has(person.groupId)
    if (!included && !mark) continue
    if (draft.changes.has(studentId) || draft.versions.get(studentId)?.version !== person.version) {
      if (draft.changes.has(studentId) || status === 'pending' || mark) {
        skipped.push({ studentId, name, seat, reason: SKIP_REASONS.CHANGED_DURING_CHECKIN })
      }
      continue
    }
    if (status !== 'pending') continue
    if (proposal && !mark) {
      proposals++
      skipped.push({ studentId, name, seat, reason: SKIP_REASONS.PROPOSAL_PENDING })
      continue
    }
    if ((!expect.after_op && (!Number.isSafeInteger(expect.rev) || expect.rev <= 0)) ||
        (localVersions && JSON.stringify(localVersions.get(studentId)) !== JSON.stringify(expect))) {
      skipped.push({ studentId, name, seat, reason: SKIP_REASONS.REVISION_UNVERIFIABLE })
      continue
    }

    if (mark) {
      marked.set(mark, (marked.get(mark) ?? 0) + 1)
      if (!included) retained.set(person.groupId, (retained.get(person.groupId) ?? 0) + 1)
      const amount = mark === 'missing' ? model.penalty?.amount : mark === 'late' ? model.latePenalty?.amount : 0
      estimatedDeduction = amount == null || estimatedDeduction == null ? null : estimatedDeduction + amount
    } else {
      automatic++
    }
    items.push({
      type: 'submission.set_status',
      input: {
        task_id: model.taskId, student_id: studentId, status: mark ?? 'on_time',
        ...(mark ? {} : { only_if_no_proposal: true }),
      },
      expect,
    })
  }
  for (const [studentId, { before, after }] of draft.changes) {
    if (!after && before) skipped.push({ studentId, name: before.name, reason: SKIP_REASONS.CHANGED_DURING_CHECKIN })
  }
  return { items, skipped, automatic, proposals, retained, marked, estimatedDeduction }
}
