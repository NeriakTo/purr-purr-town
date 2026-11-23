import { createOperation, describeTargets } from './index.js'

const undoableTypes = new Set([
  'points.adjust', 'points.apply_rule', 'submission.set_status', 'tx.correct', 'shop.purchase', 'inventory.use',
  'correction.require', 'correction.mark_returned', 'correction.confirm', 'correction.redo', 'correction.cancel',
  'payroll.run', 'duty.pay', 'confirmation.confirm',
])

export function canUndoOperationType(type) {
  return undoableTypes.has(type)
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function getReceiptTargets(receipt) {
  if (!isObject(receipt) || ('status' in receipt && receipt.status !== 'committed')) return null
  if (receipt.result?.noop === true) return []
  if (!Array.isArray(receipt.changes)) return null

  const targets = []
  for (const change of receipt.changes) {
    if (!isObject(change)) return null
    const { entity, key, prev_rev, rev } = change
    if (typeof entity !== 'string' || !isObject(key)
        || !Number.isInteger(prev_rev) || !Number.isInteger(rev)) return null
    if (prev_rev !== rev) targets.push({ entity, key })
  }
  return targets
}

export async function createUndoOperation(db, scope, originalOperation, options, originalReceipt) {
  if (!isObject(originalOperation)) {
    return { kind: 'invalid_input', field: 'originalOperation', message: '原操作須為物件' }
  }
  const { op_id: target_op_id, type } = originalOperation
  if (!canUndoOperationType(type)) return { kind: 'undo_type_unsupported', type }

  let targets
  if (originalReceipt === undefined) {
    if (type === 'confirmation.confirm') return { kind: 'undo_targets_unknown', type }
    const described = await describeTargets(originalOperation)
    targets = described.targets
  } else {
    targets = getReceiptTargets(originalReceipt)
    if (targets === null) {
      return { kind: 'invalid_input', field: 'originalReceipt', message: '原操作收據格式或狀態不符。' }
    }
  }
  return createOperation(db, scope, 'op.undo', { target_op_id, targets }, options)
}
