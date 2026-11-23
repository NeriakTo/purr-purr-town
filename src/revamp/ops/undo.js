import { createOperation, describeTargets } from './index.js'

const undoableTypes = new Set([
  'points.adjust', 'points.apply_rule', 'submission.set_status', 'tx.correct', 'shop.purchase', 'inventory.use',
  'correction.require', 'correction.mark_returned', 'correction.confirm', 'correction.redo', 'correction.cancel',
  'payroll.run', 'duty.pay', 'confirmation.confirm',
])

export function canUndoOperationType(type) {
  return undoableTypes.has(type)
}

export async function createUndoOperation(db, scope, originalOperation, options) {
  const { op_id: target_op_id, type } = originalOperation
  if (!canUndoOperationType(type)) return { kind: 'undo_type_unsupported', type }

  const { targets } = await describeTargets(originalOperation)
  return createOperation(db, scope, 'op.undo', { target_op_id, targets }, options)
}
