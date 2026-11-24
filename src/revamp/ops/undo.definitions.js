import { listOperationsInTransaction, serializeEntityKey } from '../storage/queue-storage.js'
import { pendingUndos } from './ledger-state.js'
import { noTargets } from './registry.js'
import { InvalidOperationInput, requireId } from './validation.js'

function validateTargets(targets) {
  const invalid = () => new InvalidOperationInput('targets', '復原目標須為含實體名稱與有效列鍵的陣列')
  if (!Array.isArray(targets)) throw invalid()
  for (const target of targets) {
    if (!target || typeof target !== 'object' || Array.isArray(target)) throw invalid()
    try {
      requireId(target.entity, 'targets')
      serializeEntityKey(target.key)
    } catch (error) {
      if (!(error instanceof InvalidOperationInput || error instanceof TypeError)) throw error
      throw invalid()
    }
  }
}

function prepareUndo({ target_op_id, targets = [] }) {
  requireId(target_op_id, 'target_op_id')
  validateTargets(targets)
  return { payload: { target_op_id }, targets }
}

async function checkUndo(tx, scope, { target_op_id }) {
  const operations = await listOperationsInTransaction(tx, scope)
  if (operations.some(operation => operation.op_id === target_op_id)) {
    return { kind: 'undo_target_pending', op_id: target_op_id }
  }
  const pending = pendingUndos(operations).get(target_op_id)
  if (pending) return { kind: 'undo_pending', op_id: pending.op_id }
}

export const definitions = [{
  type: 'op.undo',
  prepare: prepareUndo,
  project: () => null,
  describeTargets: noTargets,
  requiresConnection: false,
  checkInTransaction: checkUndo,
}]
