import { retryDelaySeconds } from '../queue/queue-rules.js'
import { decideReceipts } from '../queue/receipts.js'
import {
  getLocalLogin, getLocalLoginInTransaction, listOperationsInTransaction, removeOperationInTransaction,
  requestResult, runStorageTransaction, updateOperationInTransaction,
} from '../storage/queue-storage.js'
import {
  accountChanged, attentionForAction, CANCEL_ALREADY_SETTLED, CANCEL_SOURCE_PROGRAMMER_ERROR, QUEUE_WRITE_STORES,
  requireAccount, SETTLE_STORES, transition,
} from './sender-storage.js'

export { CANCEL_ALREADY_SETTLED }
export const CANCEL_CLASS_FORBIDDEN = 'CANCEL_CLASS_FORBIDDEN'
export const CANCEL_REQUEST_REJECTED = 'CANCEL_REQUEST_REJECTED'
const TEACHER_SOURCE = 'teacher'
const CANCEL_PATH = '/api/v2/ops/cancel'

function cancellationSource(operation) {
  return operation.cancelSource === TEACHER_SOURCE ? TEACHER_SOURCE : CANCEL_SOURCE_PROGRAMMER_ERROR
}

async function readOperation(tx, scope, opId) {
  const operation = await requestResult(tx.objectStore('queuedOps').get(opId))
  if (operation?.accountId === scope.accountId && operation.classId === scope.classId) return operation
}

async function changeCancellation({ db, wake }, scope, opId, stores, change) {
  const kind = await runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (!login) return 'login_required'
    if (login.accountId !== scope.accountId) return 'account_mismatch'
    const operation = await readOperation(tx, scope, opId)
    if (!operation) return 'not_found'
    return change(tx, operation)
  })
  if (kind === 'updated' || kind === 'moved') wake?.()
  return { kind }
}

export function requestCancellation(context, scope, opId) {
  return changeCancellation(context, scope, opId, QUEUE_WRITE_STORES, async (tx, operation) => {
    if (operation.status === 'cancelling') return 'already_cancelling'
    const status = transition(operation, 'cancel')
    if (!status) return 'invalid_transition'
    const updated = await updateOperationInTransaction(tx, scope, opId, {
      status, cancelSource: TEACHER_SOURCE, nextAttemptAt: 0,
    })
    return updated ? 'updated' : 'not_found'
  })
}

export function retryCancellation(context, scope, opId) {
  return changeCancellation(context, scope, opId, QUEUE_WRITE_STORES, async (tx, operation) => {
    if (operation.status !== 'cancelling') return 'not_cancelling'
    const updated = await updateOperationInTransaction(tx, scope, opId, { nextAttemptAt: 0 })
    return updated ? 'updated' : 'not_found'
  })
}

export function cancellationMoveReason(code) {
  if (code === 'CLASS_FORBIDDEN') return CANCEL_CLASS_FORBIDDEN
  if (code === 'BAD_ENVELOPE' || code === 'ROUTE_NOT_ALLOWED') return CANCEL_REQUEST_REJECTED
}

export function moveForbiddenCancellation(context, scope, opId) {
  return changeCancellation(context, scope, opId, SETTLE_STORES, async (tx, operation) => {
    if (operation.status !== 'cancelling') return 'not_cancelling'
    const reason = cancellationMoveReason(operation.cancelCode)
    if (!reason) return 'not_forbidden'
    const removed = await removeOperationInTransaction(tx, scope, opId, {
      reason,
      code: operation.cancelCode,
      originalCode: operation.lastCode ?? null,
      cancelSource: cancellationSource(operation),
      movedAt: context.clock.now(),
    })
    return removed ? 'moved' : 'not_found'
  })
}

function markCancelAttempt(db, scope, opId, now, signal) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    requireAccount(login, scope.accountId)
    if (!login.token || signal.aborted) return
    const [head] = await listOperationsInTransaction(tx, scope)
    if (head?.op_id !== opId || head.status !== 'cancelling' || head.nextAttemptAt > now()) return
    return updateOperationInTransaction(tx, scope, opId, { cancelAttempts: (head.cancelAttempts ?? 0) + 1 })
  })
}

function cancelCode(action) {
  return action.type === 'undecided' ? action.reason : action.code
}

function cancellationWait(action) {
  const wait = { ...action, cancelling: true }
  switch (action.code) {
    case 'AUTH_REQUIRED':
    case 'AUTH_EXPIRED':
      return { ...wait, type: 'wait_for_login' }
    case 'RELAY_FORBIDDEN':
      return { ...wait, type: 'wait_for_relay_pass' }
    case 'CLASS_FORBIDDEN':
      return { ...wait, type: 'wait_for_cancel', level: 'receipt' }
  }
}

function writeCancellation(db, scope, sent, action, applier, now) {
  const stores = [...new Set([...SETTLE_STORES, ...applier.stores])]
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), scope.accountId)
    const operation = await readOperation(tx, scope, sent.op_id)
    if (operation?.status !== 'cancelling' || operation.cancelAttempts !== sent.cancelAttempts) return {}

    if (action.type === 'keep_cancelling' || action.type === 'undecided') {
      const status = transition(operation, 'keep_cancelling')
      if (!status) return {}
      const wait = action.type === 'keep_cancelling' && action.waitSeconds === undefined
        ? cancellationWait(action) : undefined
      const updated = await updateOperationInTransaction(tx, scope, sent.op_id, {
        status,
        cancelCode: cancelCode(action),
        nextAttemptAt: wait ? null : now() + (action.waitSeconds ?? retryDelaySeconds(sent.cancelAttempts)) * 1000,
      })
      return updated && wait ? { wait } : {}
    }

    if (!transition(operation, 'settled')) return {}
    let attention
    let read
    if (action.type === 'needs_attention') {
      attention = attentionForAction(action, now)
    } else if (action.type === 'remove_and_read') {
      read = { ...scope }
    } else if (action.type === 'remove') {
      if (action.receipt.status === 'cancelled') {
        if (cancellationSource(operation) === CANCEL_SOURCE_PROGRAMMER_ERROR) {
          const originalCode = operation.lastCode ?? 'CANCEL_SOURCE_UNKNOWN'
          attention = attentionForAction({ ...action, code: originalCode, programmerError: true }, now)
        }
      } else {
        const applied = await applier.applyReceipt(tx, scope, action.receipt)
        if (applied.sequence === 'gap') read = { ...scope, readSinceSeq: applied.readSinceSeq }
        attention = attentionForAction({ ...action, programmerError: false }, now, CANCEL_ALREADY_SETTLED)
      }
    } else {
      return {}
    }
    const removed = await removeOperationInTransaction(tx, scope, sent.op_id, attention)
    return removed && read ? { read } : {}
  })
}

function deferCancellation(db, scope, sent, action, retryAt) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), scope.accountId)
    const operation = await readOperation(tx, scope, sent.op_id)
    if (operation?.status !== 'cancelling' || operation.cancelAttempts !== sent.cancelAttempts) return
    return updateOperationInTransaction(tx, scope, sent.op_id, {
      cancelCode: cancelCode(action),
      nextAttemptAt: retryAt,
    })
  })
}

export async function sendCancellation({ db, transport, receiptApplier, clock }, scope, opId, signal) {
  const sent = await markCancelAttempt(db, scope, opId, clock.now, signal)
  if (!sent || signal.aborted) return {}
  const login = await getLocalLogin(db)
  requireAccount(login, scope.accountId)
  if (!login.token || signal.aborted) return {}

  const bodyText = JSON.stringify({ class_id: scope.classId, op_id: opId })
  let result
  try {
    result = await transport.send({ path: CANCEL_PATH, token: login.token, bodyText })
  } catch {
    result = { kind: 'lost', reason: 'fetch_failed' }
  }
  if (signal.aborted) return {}
  const { actions: [action] } = decideReceipts({
    endpoint: 'cancel', single: true, result,
    items: [{
      op_id: opId, state: sent.status,
      internalErrors: sent.consecutiveInternalErrors ?? 0, attempts: sent.cancelAttempts,
    }],
  })
  try {
    return { ...await writeCancellation(db, scope, sent, action, receiptApplier, clock.now), login }
  } catch (error) {
    if (accountChanged(error)) throw error
    const retryAt = clock.now() + retryDelaySeconds(sent.cancelAttempts) * 1000
    try {
      await deferCancellation(db, scope, sent, action, retryAt)
    } catch (deferError) {
      if (accountChanged(deferError)) throw deferError
      // 連退避時間都存不進去時，持鎖分頁仍要等到期才可重送。
      return { retryAt }
    }
    return {}
  }
}
