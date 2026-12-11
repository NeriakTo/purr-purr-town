import { blocksNewCorrection, correctionRoundNumber, isOpenCorrection } from '../ops/correction.definitions.js'
import { compareCorrectionSeatNumbers } from '../correction/correction-model.js'
import { STATUS } from '../passport/passport-model.js'
import { assignmentStatus, hasAssignedStatus, UNKNOWN_ASSIGNMENT } from '../read/task-assignments.js'
import { taskName } from '../today/today-model.js'

const DONE = new Set(['on_time', 'late', 'makeup'])
const EXCUSED = new Set(['leave', 'exempt'])
const STATUS_ORDER = ['pending', 'on_time', 'late', 'missing', 'leave', 'exempt', 'makeup']
export const MARKS = STATUS_ORDER.slice(1)
const names = new Intl.Collator('zh-Hant-TW')
const keyed = (task, person) => JSON.stringify([task, person])
const of = (rows, entity) => rows.filter(row => row.entity === entity && row.value && row.key)

export function overviewVersion(row, knownMissing) {
  if (!row) return knownMissing ? { rev: 0 } : null
  if (row.incomplete || row.pendingOperations?.some(op => op.status === 'cancelling')) return null
  const last = row.pendingOperations?.at(-1)
  if (last) return { after_op: last.op_id }
  return Number.isSafeInteger(row.rev) && row.rev > 0 ? { rev: row.rev } : null
}

export function rosterOf(rows) {
  return of(rows, 'student').filter(row => row.value.enrollment_status === 'enrolled')
    .map(row => ({ id: row.key.student_id, seat: row.value.seat_number, name: row.value.name, incomplete: row.incomplete }))
    .sort((a, b) => (a.seat ?? Infinity) - (b.seat ?? Infinity) || names.compare(a.id, b.id))
}

export function submissionRows(rows) {
  return new Map(of(rows, 'submission').map(row => [keyed(row.key.task_id, row.key.student_id), row]))
}

export function submissionFor(index, task, person) {
  return index.get(keyed(task, person))
}

export function correctionRows(rows) {
  return of(rows, 'correction').filter(row => !row.incomplete).map(row => {
    const { key, value, pendingOperations } = row
    return {
    id: key.correction_id, taskId: value.task_id, studentId: value.student_id, status: value.status,
    round: correctionRoundNumber(row, rows), due: value.due_on, overdue: value.overdue_on, note: value.note,
    pending: Boolean(pendingOperations?.length),
    open: blocksNewCorrection({ value, pendingOperations }),
    }
  })
}

export function correctionLabel(status) {
  return { required: '要訂正', returned: '待看', redo: '已退回', confirmed: '訂正完成', cancelled: '已取消這一輪。' }[status]
}

function compareTasks(a, b) {
  return a.due.localeCompare(b.due) || names.compare(a.id, b.id)
}

function cardsOf({ rows, confirmed, effects, knownMissing, queue }, roster) {
  const submissions = submissionRows(rows)
  const creations = new Map(queue.filter(op => op.type === 'task.create').map(op => [op.payload.task_id, op.op_id]))
  const restricted = new Set(effects.filter(effect => effect.status === 'legacy_unresolved')
    .map(effect => keyed(effect.task_id, effect.student_id)))
  const legacyTasks = new Set(effects.map(effect => effect.task_id))
  const confirmedIds = new Set(of(confirmed, 'task').filter(row => !row.incomplete).map(row => row.key.task_id))
  return of(rows, 'task').filter(row => row.value.due_on && row.value.title).map(row => {
    const id = row.key.task_id
    const unresolved = []
    const people = roster.flatMap(person => {
      const key = keyed(id, person.id)
      const submission = submissions.get(key)
      const status = assignmentStatus(row, person.id, submission?.value)
      if (status === UNKNOWN_ASSIGNMENT) {
        unresolved.push(person)
        // 村莊歷史在舊紀錄讀齊前仍可顯示座號，但停用處置。
        if (legacyTasks.has(id)) return [{ ...person, status, version: null }]
      }
      if (!hasAssignedStatus(status)) return []
      const provenance = submission?.pendingOperations?.at(-1)?.op_id
      return [{
        ...person, status,
        automatic: status === 'exempt' && Boolean(provenance && provenance === creations.get(id)),
        restricted: restricted.has(key), queued: Boolean(submission?.pendingOperations?.length),
        version: person.incomplete ? null : overviewVersion(submission, knownMissing),
      }]
    })
    const done = people.filter(person => DONE.has(person.status)).length
    const total = people.filter(person => hasAssignedStatus(person.status) && !EXCUSED.has(person.status)).length
    return {
      id, people, done, total, remaining: total - done, assignmentsLoading: unresolved.length > 0,
      unresolved: row.incomplete ? unresolved : [], title: taskName(row.value),
      type: row.value.task_type, due: row.value.due_on, published: row.value.published_on,
      voided: row.value.voided === true, queued: Boolean(row.pendingOperations?.length),
      version: overviewVersion(row, false), exportable: confirmedIds.has(id),
      lastOpId: row.last_op_id,
      legacyCount: effects.filter(effect => effect.task_id === id && effect.status === 'legacy_unresolved').length,
    }
  })
}

export function buildTaskOverview({ confirmed, rows, effects = [], knownMissing = true, queue = [] }) {
  const roster = rosterOf(rows)
  const cards = cardsOf({ rows, confirmed, effects, knownMissing, queue }, roster)
  const active = cards.filter(card => !card.voided)
    .sort((a, b) => Number(!a.remaining) - Number(!b.remaining) || compareTasks(a, b))
  const voided = cards.filter(card => card.voided).sort(compareTasks)
  const activeIds = new Set(active.map(card => card.id))
  const titles = new Map(cards.map(card => [card.id, card.title]))
  const people = new Map(of(rows, 'student').map(row => [
    row.key.student_id, { seat: row.value.seat_number, name: row.value.name },
  ]))
  const corrections = correctionRows(rows).filter(round => titles.has(round.taskId)).map(round => ({
    ...round, title: titles.get(round.taskId), person: people.get(round.studentId),
  }))
  const latestRounds = new Map()
  for (const round of corrections) {
    if (!round.open) continue
    const key = keyed(round.taskId, round.studentId)
    latestRounds.set(key, Math.max(latestRounds.get(key) ?? 0, round.round))
  }
  const isCurrentRound = round => round.round === latestRounds.get(keyed(round.taskId, round.studentId))
  const ongoing = corrections.filter(round => round.open && isCurrentRound(round) && activeIds.has(round.taskId))
  const ended = corrections.filter(round => (!round.open && !isOpenCorrection(round.status)) ||
    (round.status === 'returned' && (!isCurrentRound(round) || !activeIds.has(round.taskId))))
    .sort((a, b) => names.compare(a.title, b.title) || b.round - a.round ||
      compareCorrectionSeatNumbers(a.person?.seat, b.person?.seat) ||
      (a.person?.seat == null && b.person?.seat == null ? String(a.studentId).localeCompare(String(b.studentId)) : 0))
  const incompleteByPerson = new Map(roster.map(person => [person.id, []]))
  for (const card of active) {
    for (const person of card.people) {
      if (hasAssignedStatus(person.status) && !DONE.has(person.status) && !EXCUSED.has(person.status)) {
        incompleteByPerson.get(person.id).push({ id: card.id, title: card.title, status: person.status })
      }
    }
  }
  const students = roster.map(person => ({
    ...person, tasks: incompleteByPerson.get(person.id),
    corrections: ongoing.filter(round => round.studentId === person.id && isOpenCorrection(round.status)),
  }))
  return {
    active, voided, ongoing, ended, students,
    types: [...new Set(active.map(card => card.type).filter(Boolean))].sort(names.compare),
  }
}

export function filterTasks(overview, filter, taskType = filter) {
  switch (filter) {
    case 'all': return overview.active
    case 'unfinished': return overview.active.filter(card => card.remaining > 0)
    case 'completed': return overview.active.filter(card => card.remaining === 0 && !card.assignmentsLoading)
    case 'voided': return overview.voided
    default: return overview.active.filter(card => card.type === taskType)
  }
}

export function peopleGroups(card) {
  return [
    { key: 'pending', label: STATUS.pending, people: card.people.filter(person => person.status === 'pending') },
    ...MARKS.map(status => ({ key: status, label: STATUS[status], people: card.people.filter(person => person.status === status) })),
  ].filter(group => group.people.length)
}

export function planStatus(card, people, status) {
  const allowed = []
  const restricted = []
  const unavailable = []
  for (const person of people) {
    if (!person.version || !card.people.some(candidate => candidate.id === person.id)) unavailable.push(person)
    else if (person.restricted && status !== 'makeup') restricted.push(person)
    else allowed.push(person)
  }
  return { allowed, restricted, unavailable }
}
