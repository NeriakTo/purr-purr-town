import { sameWorkspace, withScopeLogin } from "../session/login-identity.js"
import { retryDelaySeconds } from '../queue/queue-rules.js'
import { decideReceipts } from '../queue/receipts.js'
import { accountReceiptStores } from '../data/confirmed-data.js'
import { recordClassCreationAction } from '../storage/class-creation.js'
import {
  getLocalLogin, getLocalLoginInTransaction, isCurrentClass, isCurrentClassInTransaction, listOperationsInTransaction, removeOperationInTransaction,
  requestResult, runStorageTransaction, saveClassStateInTransaction, updateOperationInTransaction,
} from '../storage/queue-storage.js'
import {
  accountChanged, CANCEL_ALREADY_SETTLED, CANCEL_SOURCE_PROGRAMMER_ERROR, prepareSettlement, QUEUE_WRITE_STORES,
  requireAccount, SETTLE_STORES, settlementStores, transition,
} from './sender-storage.js'
import { committedReceiptEvent, markExpiredRequest, sendOperationRequest } from './request-effects.js'

export { CANCEL_ALREADY_SETTLED }
export const CANCEL_CLASS_FORBIDDEN = 'CANCEL_CLASS_FORBIDDEN'
export const CANCEL_REQUEST_REJECTED = 'CANCEL_REQUEST_REJECTED'
const TEACHER_SOURCE = 'teacher'
export const CANCEL_PATH = '/api/v2/ops/cancel'

export const requiresCancellation = reason =>
  reason === CANCEL_CLASS_FORBIDDEN || reason === CANCEL_REQUEST_REJECTED

function cancellationSource(operation) {
  return operation.cancelSource === TEACHER_SOURCE ? TEACHER_SOURCE : CANCEL_SOURCE_PROGRAMMER_ERROR
}

async function readOperation(tx, scope, opId) {
  const operation = await requestResult(tx.objectStore('queuedOps').get(opId))
  if (operation?.accountId === scope.accountId && operation.classId === scope.classId &&
      (operation.clearGeneration ?? 0) === (scope.clearGeneration ?? 0)) return operation
}

async function changeCancellation({ db, wake }, scope, opId, stores, change) {
  const kind = await runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (!login) return 'login_required'
    if (login.accountId !== scope.accountId || (scope.login && !sameWorkspace(scope.login, login))) return 'account_mismatch'
    const operation = await readOperation(tx, scope, opId)
    if (!operation) return 'not_found'
    return change(tx, operation)
  })
  if (kind === 'updated' || kind === 'moved') wake?.()
  return { kind }
}

export function requestCancellation(context, scope, opId) {
  const { db, wake } = context
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', tx =>
    markCancellationInTransaction(tx, scope, opId)).then(kind => {
    if (kind === 'updated') wake?.()
    return { kind }
  })
}

export async function markCancellationInTransaction(tx, scope, opId) {
  const login = await getLocalLoginInTransaction(tx)
  if (!login) return 'login_required'
  if (login.accountId !== scope.accountId || (scope.login && !sameWorkspace(scope.login, login))) return 'account_mismatch'
  const operation = await readOperation(tx, scope, opId)
  if (!operation) return 'not_found'
  if (operation.status === 'cancelling') return 'already_cancelling'
  const status = transition(operation, 'cancel')
  if (!status) return 'invalid_transition'
  const updated = await updateOperationInTransaction(tx, scope, opId, {
    status, cancelSource: TEACHER_SOURCE, nextAttemptAt: 0,
  })
  return updated ? 'updated' : 'not_found'
}

export function retryCancellation(context, scope, opId) {
  return changeCancellation(context, scope, opId, QUEUE_WRITE_STORES, async (tx, operation) => {
    if (operation.status !== 'cancelling') return 'not_cancelling'
    const updated = await updateOperationInTransaction(tx, scope, opId, { nextAttemptAt: 0 })
    return updated ? 'updated' : 'not_found'
  })
}

export function moveForbiddenCancellation(context, scope, opId) {
  return changeCancellation(context, scope, opId, QUEUE_WRITE_STORES, (_tx, operation) => {
    if (operation.status !== 'cancelling') return 'not_cancelling'
    if (['CLASS_FORBIDDEN', 'BAD_ENVELOPE', 'ROUTE_NOT_ALLOWED'].includes(operation.cancelCode)) return 'unresolved'
    return 'not_forbidden'
  })
}

function markCancelAttempt(db, scope, opId, now, signal) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    requireAccount(login, scope.accountId, scope.login)
    if (!login.token || signal.aborted || !await isCurrentClassInTransaction(tx, scope)) return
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
    case 'ORIGIN_FORBIDDEN':
      return { ...wait, type: 'wait_for_cancel', level: 'receipt' }
  }
}

function writeCancellation(db, scope, sent, action, applier, now) {
  const stores = settlementStores([...SETTLE_STORES, ...applier.stores, ...accountReceiptStores([action])])
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), scope.accountId, scope.login)
    const operation = await readOperation(tx, scope, sent.op_id)
    if (operation?.status !== 'cancelling' || operation.cancelAttempts !== sent.cancelAttempts) return {}

    const creation = await recordClassCreationAction(tx, scope, operation, action)
    if (creation === undefined && action.code === 'CLASS_FORBIDDEN') {
      await saveClassStateInTransaction(tx, scope, { accessDenied: true })
    }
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
      return { wait: updated && wait, creationChanged: creation === true }
    }

    if (!transition(operation, 'settled')) return {}
    const settled = await prepareSettlement(tx, scope, action, applier, now, {
      cancelSource: cancellationSource(operation), originalCode: operation.lastCode,
    }, operation)
    if (!settled) return {}
    const removed = await removeOperationInTransaction(tx, scope, sent.op_id, settled.attention)
    return removed ? {
      read: settled.read, outcome: settled.outcome, receiptEvent: committedReceiptEvent(scope, operation, action.receipt),
      creationChanged: creation === true,
    } : {}
  })
}

function deferCancellation(db, scope, sent, action, retryAt) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), scope.accountId, scope.login)
    const operation = await readOperation(tx, scope, sent.op_id)
    if (operation?.status !== 'cancelling' || operation.cancelAttempts !== sent.cancelAttempts) return
    return updateOperationInTransaction(tx, scope, sent.op_id, {
      cancelCode: cancelCode(action),
      nextAttemptAt: retryAt,
    })
  })
}

export async function sendCancellation({
  db, transport, receiptApplier, clock, markRequiresLogin, markClassRequiresLogin, rememberWait,
}, scope, opId, signal) {
  const sent = await markCancelAttempt(db, scope, opId, clock.now, signal)
  if (!sent || signal.aborted) return {}
  const login = await getLocalLogin(db)
  requireAccount(login, scope.accountId, scope.login)
  if (!login.token || signal.aborted || !await isCurrentClass(db, scope)) return {}

  const requestScope = withScopeLogin({ ...scope }, login)
  const bodyText = JSON.stringify({ class_id: scope.classId, op_id: opId })
  const result = await sendOperationRequest(transport, CANCEL_PATH, login.token, bodyText, requestScope)
  const { actions: [action] } = decideReceipts({
    endpoint: 'cancel', single: true, result,
    items: [{
      op_id: opId, state: sent.status,
      internalErrors: sent.consecutiveInternalErrors ?? 0, attempts: sent.cancelAttempts,
    }],
  })
  if (signal.aborted || !await isCurrentClass(db, scope)) return {}
  requireAccount(await getLocalLogin(db), scope.accountId, login)
  await markExpiredRequest(markRequiresLogin, [action], login.token, login, requestScope, markClassRequiresLogin)
  if (signal.aborted) return {}
  try {
    const written = await writeCancellation(db, requestScope, sent, action, receiptApplier, clock.now)
    if (written.wait) rememberWait?.(written.wait, login.token)
    return written
  } catch (error) {
    if (accountChanged(error)) throw error
    const retryAt = clock.now() + retryDelaySeconds(sent.cancelAttempts) * 1000
    try {
      await deferCancellation(db, requestScope, sent, action, retryAt)
    } catch (deferError) {
      if (accountChanged(deferError)) throw deferError
      // 連退避時間都存不進去時，持鎖分頁仍要等到期才可重送。
      return { retryAt }
    }
    return {}
  }
}
