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

  const rules = rows.filter(row => row.entity === 'rule' && !row.incomplete &&
    row.value.kind === 'event' && row.value.event === 'submission.missing' && row.value.disabled === false)
  const rule = rules.length === 1 ? rules[0] : null
  const penalty = Number.isSafeInteger(rule?.rev) && rule.rev > 0 && Number.isSafeInteger(rule.value.amount) && rule.value.amount < 0
    ? { amount: -rule.value.amount, version: [rule.key.rule_id, rule.rev] }
    : null

  const groups = new Map(buildPlaza({ rows: rows.filter(row => !row.incomplete), date }).squads.map(squad => [squad.code, squad]))
  return {
    availability, taskId, date, title: taskName(task?.value), people, groups, penalty,
    version: JSON.stringify([availability, revision(task), penalty, people.map(person => [person.id, person.version])]),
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

export function planCheckin(model, draft) {
  const items = []
  const retained = new Map()
  const marked = new Map()
  let automatic = 0
  let proposals = 0
  if (model.availability !== 'open') return { items, automatic, proposals, retained, marked }
  for (const person of model.people) {
    const mark = draft.marks.get(person.id)
    const included = !draft.excludedGroups.has(person.groupId)
    if (person.status !== 'pending') continue
    if (mark) {
      marked.set(mark, (marked.get(mark) ?? 0) + 1)
      if (!included) retained.set(person.groupId, (retained.get(person.groupId) ?? 0) + 1)
    } else if (person.proposal) {
      proposals++
      continue
    } else if (!included || draft.changes.has(person.id)) {
      continue
    } else {
      automatic++
    }
    items.push({
      type: 'submission.set_status',
      input: {
        task_id: model.taskId, student_id: person.id, status: mark ?? 'on_time',
        ...(mark ? {} : { only_if_no_proposal: true }),
      },
      expect: person.expect,
    })
  }
  return { items, automatic, proposals, retained, marked }
}
