import { blocksNewCorrection, CORRECTION_ENTITY, isOpenCorrection } from '../ops/correction.definitions.js'
import { taskName } from '../today/today-model.js'

export function blockedCorrectionStudents(rows, taskId) {
  return new Set(rows.filter(row => row.entity === CORRECTION_ENTITY && row.value?.task_id === taskId &&
    blocksNewCorrection(row)).map(row => row.value.student_id))
}

export function correctionRoster(rows) {
  return rows.filter(row => row.entity === 'student' && row.value)
    .map(({ key, value }) => ({ id: key.student_id, seat: value.seat_number, name: value.name, status: value.enrollment_status }))
    .sort((a, b) => a.seat - b.seat)
}

export function trackedCorrections(rows, roster) {
  const groups = new Map()
  const people = new Map(roster.map(person => [person.id, person]))
  const tasks = new Map(rows.filter(row => row.entity === 'task' && row.value && !row.value.voided)
    .map(row => [row.key.task_id, taskName(row.value)]))
  for (const row of rows) {
    if (row.entity !== CORRECTION_ENTITY || !row.value) continue
    const { task_id, student_id, status, due_on, note } = row.value
    const person = people.get(student_id)
    if (!person || !tasks.has(task_id)) continue
    const markers = row.pendingOperations ?? []
    const pendingConfirm = status === 'confirmed' && markers.length > 0
    const pendingCancel = status === 'cancelled' && markers.length > 0
    const pending = pendingConfirm || pendingCancel
    if (!isOpenCorrection(status) && !pending) continue
    if (!groups.has(task_id)) groups.set(task_id, { taskId: task_id, title: tasks.get(task_id), entries: [] })
    groups.get(task_id).entries.push({
      id: row.key.correction_id, person, dueOn: due_on, note, pending: pendingConfirm, pendingCancel,
      disabled: pending || markers.some(item => item.status === 'cancelling') ||
        !['enrolled', 'home_study'].includes(person.status),
    })
  }
  for (const group of groups.values()) group.entries.sort((a, b) => a.person.seat - b.person.seat)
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
