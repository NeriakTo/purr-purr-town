import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { createUndoOperations, canUndoOperationType } from '../ops/undo.js'
import { retryAttentionCancellation } from '../sender/attention-cancellation.js'
import { CANCEL_ALREADY_SETTLED, requestCancellation, retryCancellation } from '../sender/cancellation.js'
import { lookupOperations } from '../sender/lookup.js'
import { requestResult, runStorageTransaction, saveNeedsAttentionInTransaction, StorageError, writeClassDataInTransaction } from '../storage/queue-storage.js'
import { acknowledgeAttention, reapplyAttention } from './attention.js'

export function activeConnection(db, scope) {
  const state = appStore.getState()
  return state.db === db && state.scope === scope && state.login?.accountId === scope.accountId
}

export function canRestore(record) {
  const receipt = record.receipt
  return !record.undoOpId && record.reason === CANCEL_ALREADY_SETTLED && receipt?.op_id === record.op_id &&
    receipt.status === 'committed' && receipt.result?.noop !== true && Array.isArray(receipt.changes) &&
    canUndoOperationType(record.operation.type)
}

async function restoreResult(db, scope, record, runtime) {
  if (!canRestore(record)) return false
  const result = await createUndoOperations(db, scope, [{ originalOperation: record.operation, originalReceipt: record.receipt }], {
    randomUUID: () => globalThis.crypto.randomUUID(), now: Date.now, ...runtime?.operationOptions,
    extraStores: ['needsAttention'],
    async afterCreateInTransaction(tx, _batchScope, [undo]) {
      const fresh = await requestResult(tx.objectStore('needsAttention').get([scope.accountId, scope.classId, record.op_id]))
      if (!activeConnection(db, scope) || !fresh || !canRestore(fresh) || JSON.stringify(record.receipt) !== JSON.stringify(fresh.receipt)) {
        throw new StorageError('ATTENTION_CHANGED', '原放棄紀錄已變更')
      }
      await saveNeedsAttentionInTransaction(tx, scope, fresh.operation, { ...fresh, undoOpId: undo.op_id })
    },
  })
  if (result.kind === 'created') runtime?.wake()
  return result.kind === 'created'
}

async function applyDecision(db, scope, decision, runtime) {
  const { action, operation, members, record, offline } = decision
  switch (action) {
    case 'cancel': {
      const context = runtime?.getCancellationContext() ?? { db }
      const result = operation.status === 'cancelling'
        ? await retryCancellation(context, scope, operation.op_id)
        : await requestCancellation(context, scope, operation.op_id)
      return ['updated', 'already_cancelling'].includes(result.kind)
    }
    case 'retry':
      return await runtime?.retryPaused(scope, operation.op_id) === true
    case 'lookup': {
      const context = runtime?.getRequestContext()
      if (!context || offline) return false
      const outcome = await lookupOperations(context, scope, [operation.op_id])
      return outcome.kind === 'complete' && outcome.results.some(item => item.kind === 'settled')
    }
    case 'acknowledge': {
      const result = await acknowledgeAttention({ db, isActive: () => activeConnection(db, scope) },
        scope, members.map(item => item.op_id), members)
      return result.kind === 'acknowledged'
    }
    case 'reapply': {
      const context = runtime?.getAttentionContext()
      if (!context) return false
      const result = await reapplyAttention({ ...context, isActive: () => activeConnection(db, scope) },
        scope, members.map(item => item.op_id), members)
      if (result.kind === 'reapplied') runtime?.wake()
      return result.kind === 'reapplied' || result.kind === 'acknowledged'
    }
    case 'retryCancellation': {
      const context = runtime?.getRequestContext()
      if (!context || offline) return false
      const result = await retryAttentionCancellation(context, scope, record.op_id)
      return result.kind === 'settled'
    }
    case 'undo':
      return restoreResult(db, scope, record, runtime)
    default:
      return false
  }
}

export async function decideConnection(db, scope, decision) {
  if (!activeConnection(db, scope)) return false
  const result = await applyDecision(db, scope, decision, getSyncRuntime())
  if (decision.members?.some(record => record.operation.type === 'task.update')) {
    return runStorageTransaction(db, ['localLogin', 'classState'], 'readonly',
      tx => writeClassDataInTransaction(tx, scope, () => {
        if (activeConnection(db, scope)) appStore.notifyDataChanged()
        return result
      })).catch(() => false)
  }
  if (activeConnection(db, scope)) appStore.notifyDataChanged()
  return result
}
