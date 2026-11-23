import { createOperation, describeTargets } from './index.js'

const undoableTypes = new Set([
  'points.adjust', 'points.apply_rule', 'submission.set_status', 'tx.correct', 'shop.purchase', 'inventory.use',
  'correction.require', 'correction.mark_returned', 'correction.confirm', 'correction.redo', 'correction.cancel',
  'payroll.run', 'duty.pay', 'confirmation.confirm',
])

export function canUndoOperationType(type) {
  return undoableTypes.has(type)
}

export async function createUndoOperation(db, scope, originalOperation, options, originalReceipt) {
  if (!originalOperation || typeof originalOperation !== 'object' || Array.isArray(originalOperation)) {
    return { kind: 'invalid_input', field: 'originalOperation', message: '原操作須為物件' }
  }
  const { op_id: target_op_id, type } = originalOperation
  if (!canUndoOperationType(type)) return { kind: 'undo_type_unsupported', type }

  let targets
  if (originalReceipt == null) {
    if (type === 'confirmation.confirm') return { kind: 'undo_targets_unknown', type }
    const described = await describeTargets(originalOperation)
    targets = described.targets
  } else {
    targets = originalReceipt.result?.noop === true ? [] : originalReceipt.changes
      .filter(({ prev_rev, rev }) => prev_rev !== rev)
      .map(({ entity, key }) => ({ entity, key }))
  }
  return createOperation(db, scope, 'op.undo', { target_op_id, targets }, options)
}
