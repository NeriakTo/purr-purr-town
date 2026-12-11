import {
  blocksNewCorrection, canRedoCorrection, CORRECTION_ENTITY, correctionRoundNumber, isOpenCorrection,
  pendingRedoRounds, REDO_CORRECTION, relatedCorrectionRounds, SET_CORRECTION_DUE,
} from '../ops/correction.definitions.js'
import { taskName } from '../today/today-model.js'

export function blockedCorrectionStudents(rows, taskId) {
  return new Set(rows.filter(row => row.entity === CORRECTION_ENTITY && row.value?.task_id === taskId &&
    blocksNewCorrection(row)).map(row => row.value.student_id))
}

export function compareCorrectionSeatNumbers(left, right) {
  const a = left ?? Number.POSITIVE_INFINITY
  const b = right ?? Number.POSITIVE_INFINITY
  if (a !== b) return a - b
  return 0
}

function compareRosterSeats(left, right) {
  return compareCorrectionSeatNumbers(left.seat, right.seat) ||
    (left.seat == null && right.seat == null ? String(left.id).localeCompare(String(right.id)) : 0)
}

export function correctionRoster(rows) {
  return rows.filter(row => row.entity === 'student' && row.value)
    .map(({ key, value }) => ({ id: key.student_id, seat: value.seat_number, name: value.name, status: value.enrollment_status }))
    .sort(compareRosterSeats)
}

export function trackedCorrections(rows, roster, queue = [], { includeInactive = false, operations = [] } = {}) {
  const groups = new Map()
  const people = new Map(roster.map(person => [person.id, person]))
  const tasks = new Map(rows.filter(row => row.entity === 'task' && row.value && !row.incomplete &&
    (includeInactive || !row.value.voided))
    .map(row => [row.key.task_id, row.value]))
  const operationTypes = new Map(queue.map(op => [op.op_id, op.type]))
  const undoPending = pendingRedoRounds(queue, operations)
  for (const row of rows) {
    if (row.entity !== CORRECTION_ENTITY || !row.value) continue
    const { task_id, student_id, status, due_on, note } = row.value
    const person = people.get(student_id)
    if (!person || !tasks.has(task_id)) continue
    const markers = row.pendingOperations ?? []
    const pendingAction = markers.map(marker => operationTypes.get(marker.op_id))
      .find(type => type === REDO_CORRECTION || type === SET_CORRECTION_DUE)
    const pendingConfirm = status === 'confirmed' && markers.length > 0
    const pendingCancel = status === 'cancelled' && markers.length > 0
    const pending = pendingConfirm || pendingCancel
    if (!groups.has(task_id)) groups.set(task_id, { taskId: task_id, title: taskName(tasks.get(task_id)), entries: [], ended: [] })
    const group = groups.get(task_id)
    const related = relatedCorrectionRounds(rows, row.value)
    const enrolled = ['enrolled', 'home_study'].includes(person.status)
    const actions = []
    if (enrolled && !tasks.get(task_id).voided && !row.incomplete && row.rev > 0 && !markers.length &&
        !related.some(other => other.pendingOperations?.length || undoPending.has(other.key.correction_id))) {
      if (canRedoCorrection(row, related)) actions.push(REDO_CORRECTION)
      if (isOpenCorrection(status)) actions.push('correction.cancel', SET_CORRECTION_DUE)
    }
    const entry = {
      id: row.key.correction_id, person, dueOn: due_on, note, pending: pendingConfirm, pendingCancel, pendingAction,
      round: correctionRoundNumber(row, rows), status, rev: row.rev, basisRev: row.basis_rev, actions,
      pendingUndo: undoPending.has(row.key.correction_id),
      disabled: pending || Boolean(pendingAction) || undoPending.has(row.key.correction_id) ||
        markers.some(item => item.status === 'cancelling') || !enrolled,
    }
    if (isOpenCorrection(status) || pending) group.entries.push(entry)
    else group.ended.push(entry)
  }
  for (const group of groups.values()) {
    group.entries.sort((a, b) => compareRosterSeats(a.person, b.person))
    group.ended.sort((a, b) => compareCorrectionSeatNumbers(a.person.seat, b.person.seat) ||
      b.round - a.round || String(a.person.id).localeCompare(String(b.person.id)))
  }
  return [...groups.values()]
}

export function summarizeCorrectionBatch(batch) {
  const { rows } = batch
  const changed = entry => entry?.kind === 'committed' && entry.receipt?.result?.noop === false
  const conflicts = rows.filter(row => row.undo?.receipt?.code === 'UNDO_CONFLICT')
  return {
    committed: rows.filter(row => changed(row.original)).length,
    restored: rows.filter(row => changed(row.undo)).length,
    pending: rows.filter(row => row.original.kind === 'pending' || row.undo?.kind === 'pending' ||
      (batch.restored && row.abandonRequested && changed(row.original) && !row.undo)).length,
    restorable: !batch.restored && rows.some(row => row.original.kind === 'pending' || changed(row.original)),
    rejected: rows.some(row => ['rejected', 'programmer_error', 'held', 'cancelled'].includes(row.original.kind) && !row.abandonRequested),
    undoFailed: rows.some(row => row.undo && row.undo.kind !== 'pending' && !changed(row.undo) &&
      row.undo.receipt?.code !== 'UNDO_CONFLICT' ||
      row.abandonRequested && ['rejected', 'programmer_error', 'held'].includes(row.original.kind)),
    conflicts,
  }
}
