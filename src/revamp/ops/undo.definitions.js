import { getClassStateInTransaction, listOperationsInTransaction, requestResult, serializeEntityKey } from '../storage/queue-storage.js'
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

function prepareBatchUndo({ batch_id, expect_op_count }) {
  requireId(batch_id, 'batch_id')
  if (!Number.isInteger(expect_op_count) || expect_op_count < 1 || expect_op_count > 50) {
    throw new InvalidOperationInput('expect_op_count', '成立筆數須介於一到五十筆')
  }
  return { payload: { batch_id, expect_op_count } }
}

function batchBasis(batch) {
  return JSON.stringify([
    batch.effective_at, batch.op_count, batch.undone,
    batch.members?.map(member => [member.op_id, member.basis_rev, member.result, member.can_undo]),
  ])
}

export function agentUndoOptions(batch, options = {}, member) {
  return {
    ...options,
    extraStores: [...(options.extraStores ?? []), 'derivedState'],
    async checkCreateInTransaction(tx, scope, payload) {
      const [derived, state, queue] = await Promise.all([
        requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId])),
        getClassStateInTransaction(tx, scope),
        listOperationsInTransaction(tx, scope),
      ])
      const fresh = derived?.agent_batches.find(row => row.batch_id === batch.batch_id)
      if (!fresh || batchBasis(fresh) !== batchBasis(batch) || (state.readSyncedSeq ?? 0) < state.seenSeq) {
        return { kind: 'agent_batch_stale' }
      }
      const targets = new Set(fresh.members.map(row => row.op_id))
      const pending = queue.find(op =>
        (op.type === 'batch.undo' && op.payload.batch_id === batch.batch_id) ||
        (op.type === 'op.undo' && targets.has(op.payload.target_op_id)))
      if (pending) return { kind: 'undo_pending', op_id: pending.op_id }
      if (member ? !fresh.members.some(row => row.op_id === member.op_id && row.can_undo)
        : fresh.undone || !fresh.members.some(row => row.can_undo)) return { kind: 'agent_batch_stale' }
      return options.checkCreateInTransaction?.(tx, scope, payload)
    },
  }
}

definitions.push({
  type: 'batch.undo',
  prepare: prepareBatchUndo,
  project: () => null,
  describeTargets: noTargets,
  requiresConnection: true,
})
