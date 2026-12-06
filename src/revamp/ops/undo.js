import { createOperation, createOperationBatch, describeTargets } from './index.js'
import { agentUndoOptions } from './undo.definitions.js'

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

export async function createUndoOperations(db, scope, items, options) {
  if (!Array.isArray(items) || items.length === 0) {
    return { kind: 'invalid_input', field: 'items', message: '須提供非空的復原項目陣列' }
  }

  const undoItems = []
  for (const [index, item] of items.entries()) {
    if (!isObject(item)) {
      return { kind: 'invalid_input', field: 'items', message: '復原項目須為物件', index }
    }
    const { originalOperation, originalReceipt } = item
    if (!isObject(originalOperation)) {
      return { kind: 'invalid_input', field: 'originalOperation', message: '原操作須為物件', index }
    }
    const { type, op_id: target_op_id } = originalOperation
    if (!canUndoOperationType(type)) return { kind: 'undo_type_unsupported', type, index }

    let targets
    if (originalReceipt === undefined) {
      if (type === 'confirmation.confirm') return { kind: 'undo_targets_unknown', type, index }
      const described = await describeTargets(originalOperation)
      targets = described.targets
    } else {
      targets = getReceiptTargets(originalReceipt)
      if (targets === null) {
        return { kind: 'invalid_input', field: 'originalReceipt', message: '原操作收據格式或狀態不符。', index }
      }
    }
    undoItems.push({ type: 'op.undo', input: { target_op_id, targets } })
  }
  return createOperationBatch(db, scope, undoItems, options)
}

export function createBatchUndoOperation(db, scope, batch, options) {
  return createOperation(db, scope, 'batch.undo',
    { batch_id: batch?.batch_id, expect_op_count: batch?.op_count },
    agentUndoOptions(batch, options))
}
