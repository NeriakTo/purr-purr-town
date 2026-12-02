import { isOpenCorrection, pendingRedoRounds } from '../ops/correction.definitions.js'
import { pendingUndos } from '../ops/ledger-state.js'

export const CONFIRM = 'correction.confirm'
export const CANCEL = 'correction.cancel'
export const UNDO = 'op.undo'

const roundId = operation => operation.payload?.correction_id
const isConfirmed = operation => operation?.type === CONFIRM
const redoUndos = data => pendingRedoRounds(data.queue, [
  ...data.operations, ...(data.correctionBatches ?? []).flatMap(batch => batch.rows.map(row => row.operation)),
])

export function correctionEvidence({ operations, correctionBatches = [] }) {
  const local = correctionBatches.flatMap(batch => batch.rows)
  const confirmed = new Map()
  const receipts = new Map()
  const undone = new Set()
  for (const op of operations) {
    if (isConfirmed(op)) confirmed.set(op.op_id, op)
    if (op.type === UNDO) undone.add(op.payload.target_op_id)
  }
  for (const item of local) {
    if (!isConfirmed(item.operation) || item.original.kind !== 'committed' ||
        item.original.receipt?.status !== 'committed' || item.original.receipt.result?.noop !== false) continue
    const id = item.operation.op_id
    receipts.set(id, item.original.receipt)
    if (!confirmed.has(id)) confirmed.set(id, { ...item.operation, class_seq: item.original.receipt.class_seq })
    if (item.undo?.kind === 'committed') undone.add(id)
  }
  return { confirmed, receipts, undone }
}

export function originalConfirmation(evidence, round) {
  if (round.status !== 'confirmed') return null
  const candidates = [...evidence.confirmed.values()].filter(op => roundId(op) === round.id &&
    !evidence.undone.has(op.op_id) && Number.isSafeInteger(op.class_seq))
  return candidates.sort((a, b) => b.class_seq - a.class_seq)[0] ?? null
}

export function confirmationChange(receipt, operation, round) {
  if (receipt?.op_id !== operation?.op_id || receipt?.status !== 'committed' ||
      (receipt.op_type != null && receipt.op_type !== CONFIRM) || receipt.result?.noop ||
      !isConfirmed(operation) || roundId(operation) !== round.id || !Array.isArray(receipt.changes)) return null
  return receipt.changes.find(change => change.entity === 'correction' && change.key?.correction_id === round.id &&
    isOpenCorrection(change.prev_value?.status) && change.value?.status === 'confirmed' &&
    Number.isInteger(change.prev_rev) && Number.isInteger(change.rev) && change.prev_rev < change.rev &&
    change.rev <= round.rev && (round.basisRev === undefined || change.rev === round.basisRev)) ?? null
}

export function passportCorrectionRows(data, rounds, { focusedId, retained, lookup = new Map() }) {
  const evidence = correctionEvidence(data)
  const redoPending = redoUndos(data)
  const undos = new Map()
  for (const [target, operation] of pendingUndos(data.queue)) {
    const original = evidence.confirmed.get(target)
    if (original) undos.set(roundId(original), operation)
  }
  const queued = new Map(data.queue.map(op => [op.op_id, op]))
  const openTasks = new Set(rounds.filter(round => isOpenCorrection(round.status)).map(round => round.taskId))
  const latest = new Map()
  const items = rounds.map(round => {
    const original = originalConfirmation(evidence, round)
    if (original && !round.incomplete && (latest.get(round.taskId)?.number ?? -1) < round.number) {
      latest.set(round.taskId, round)
    }
    const originalReceipt = original && (lookup.get(original.op_id) ?? evidence.receipts.get(original.op_id))
    const change = confirmationChange(originalReceipt, original, round)
    const undo = undos.get(round.id)
    const projectsUndo = undo && change && undo.payload.target_op_id === original.op_id && !openTasks.has(round.taskId)
    const pending = undo || redoPending.get(round.id) || queued.get(round.pendingOperations.at(-1)?.op_id)
    return {
      ...round, original, pending, originalReceipt: change ? originalReceipt : undefined,
      projectedStatus: projectsUndo ? change.prev_value.status : round.status,
    }
  })
  return items.filter(round => round.id === focusedId || retained.has(round.id) || isOpenCorrection(round.status) ||
    round.pending || latest.get(round.taskId)?.id === round.id)
}

export function correctionPlan(snapshot, model, base, action, receipt) {
  const { id, status, rev } = base
  const fresh = model?.corrections.find(round => round.id === id)
  if (!fresh || fresh.incomplete || fresh.status !== status || fresh.rev !== rev || fresh.basisRev !== base.basisRev ||
      fresh.taskId !== base.taskId ||
      fresh.pendingOperations.length || redoUndos(snapshot).has(id) ||
      !['enrolled', 'home_study'].includes(model.student.enrollment_status)) {
    return { kind: 'changed' }
  }

  if (action.type !== UNDO) {
    if (!isOpenCorrection(status)) return { kind: 'changed' }
    const input = { correction_id: id }
    if (action.type === CANCEL) input.reverse_effects = action.refund
    return { kind: 'ready', items: [{ type: action.type, input }] }
  }

  const evidence = correctionEvidence(snapshot)
  if (base.original && evidence.undone.has(base.original.op_id)) return { kind: 'already_undone' }
  const original = originalConfirmation(evidence, fresh)
  if (!original) return { kind: 'missing_confirmation' }
  if (original.op_id !== base.original?.op_id) return { kind: 'changed' }
  if (pendingUndos(snapshot.queue).has(original.op_id)) return { kind: 'busy' }
  const originalReceipt = receipt ?? evidence.receipts.get(original.op_id)
  return { kind: 'ready', items: [{ type: UNDO, input: { original,
    receipt: confirmationChange(originalReceipt, original, fresh) ? originalReceipt : undefined,
  } }] }
}

export function correctionConflictPaths(conflict, round, rounds, book) {
  const blocking = conflict.current?.reason === 'open_round_exists'
  const open = rounds.find(item => item.taskId === round.taskId && item.studentId === round.studentId &&
    isOpenCorrection(item.status) && !item.incomplete && (!blocking || item.id === conflict.current.correction_id))
  const reward = !blocking && book.groups.find(group => group.root.op_id === conflict.operation.payload.target_op_id &&
    group.root.student_id === round.studentId && group.root.kind === 'rule_auto' && group.root.amount > 0 &&
    group.effectiveAmount > 0 && group.reverse && !group.pending)
  return { open, reward }
}

export function correctionRefund(operation, event, round, book) {
  const effects = event?.result?.effects_reversed
  if (event?.op_id === operation.op_id && event.type === operation.type && Array.isArray(effects)) {
    return effects.filter(effect => effect.subject_key === round.id &&
      ['correction.confirmed', 'correction.overdue'].includes(effect.event) && Number.isFinite(effect.effective_amount))
      .map(effect => -effect.effective_amount)
  }

  return book.groups.flatMap(group => group.entries.filter(entry => entry.kind === 'reversal' &&
    entry.op_id === operation.op_id && Number.isFinite(entry.amount)).map(entry => entry.amount))
}
