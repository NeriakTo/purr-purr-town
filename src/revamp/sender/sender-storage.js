import { retryDelaySeconds, transitionQueueState } from '../queue/queue-rules.js'
import { CLASS_STATUS_OPERATION, confirmedClassStatus } from '../data/class-write-policy.js'
import { quickTagsSave } from '../comments/comment-quick-tags.js'
import { accountReceiptStores } from '../data/confirmed-data.js'
import { sameWorkspace, withScopeLogin } from '../session/login-identity.js'
import { creationAwaitsServer, recordClassCreationAction } from '../storage/class-creation.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, isCurrentClassInTransaction, listOperationsInTransaction, removeOperationInTransaction,
  requestResult, runStorageTransaction, saveClassStateInTransaction, saveNeedsAttentionInTransaction, serializeEntityKey, updateOperationInTransaction,
} from '../storage/queue-storage.js'

const QUEUE_STORE = 'queuedOps'
export const QUEUE_WRITE_STORES = ['localLogin', QUEUE_STORE, 'classState']
export const SETTLE_STORES = [...QUEUE_WRITE_STORES, 'queuedTargets', 'needsAttention', 'confirmedRows']
const baseSettlementStoreCount = SETTLE_STORES.length
export const CANCEL_SOURCE_PROGRAMMER_ERROR = 'programmer_error'
export const CANCEL_ALREADY_SETTLED = 'CANCEL_ALREADY_SETTLED'
export const RETIRED_STUDENT_PROPOSAL = 'RETIRED_STUDENT_PROPOSAL'

let settlementObserver

export function registerSettlementObserver(observer) {
  settlementObserver = observer
  // 查詢未決也沿用這份結案交易範圍。
  SETTLE_STORES.splice(baseSettlementStoreCount, Infinity, ...(observer?.stores ?? []).filter(store => !QUEUE_WRITE_STORES.includes(store)))
}

export function settlementStores(stores) {
  return [...new Set([...stores, ...(settlementObserver?.stores ?? [])])]
}

export async function observeSettlement(tx, scope, opId, kind, reason, receipt, inAttention) {
  const observer = settlementObserver
  if (!observer || !observer.stores.every(store => tx.objectStoreNames.contains(store))) return
  const evidence = receipt && {
    op_id: receipt.op_id, status: receipt.status, code: receipt.code, class_seq: receipt.class_seq,
    result: receipt.result, changes: receipt.changes, warnings: receipt.warnings, current: receipt.current,
  }
  await observer.onSettlement(tx, { ...scope, op_id: opId, kind, reason, receipt: evidence, inAttention })
}

function readRequest(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), { once: true })
    request.addEventListener('error', () => reject(request.error), { once: true })
  })
}

export function requireAccount(login, accountId, expected) {
  const code = !login ? 'LOGIN_REQUIRED' : login.accountId !== accountId ? 'ACCOUNT_MISMATCH' :
    expected && !sameWorkspace(login, expected) ? 'STALE_LOGIN' : null
  if (!code) return
  throw Object.assign(new Error('本機登入帳號已變更'), { code })
}

export const accountChanged = error => ['ACCOUNT_MISMATCH', 'LOGIN_REQUIRED', 'STALE_LOGIN'].includes(error?.code)

export function readAccountOperations(tx, accountId) {
  return readRequest(tx.objectStore(QUEUE_STORE).index('byAccount').getAll(accountId))
}

export function transition(operation, event) {
  const result = transitionQueueState(operation.status, event)
  return result.ok ? result.state : undefined
}

const decisionTypes = new Set(['confirmation.confirm', 'confirmation.reject'])

export async function retireStudentProposalQueue(db, accountId, operations, expected) {
  if (!operations.some(op => op.cancelSource !== RETIRED_STUDENT_PROPOSAL &&
      (op.type === 'submission.propose' || decisionTypes.has(op.type)))) return false
  return runStorageTransaction(db, [...SETTLE_STORES, 'confirmedRows'], 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), accountId, expected)
    let updated = false
    for (const operation of await readAccountOperations(tx, accountId)) {
      if (operation.cancelSource === RETIRED_STUDENT_PROPOSAL) continue
      const { classId, clearGeneration, op_id: id, type, payload } = operation
      const scope = { classId, accountId, clearGeneration }
      if (type !== 'submission.propose') {
        if (!decisionTypes.has(type)) continue
        const key = serializeEntityKey({ confirmation_id: payload.confirmation_id })
        const row = await requestResult(tx.objectStore('confirmedRows').get([accountId, classId, 'confirmation', key]))
        if (row?.value?.kind !== 'leader_proposal') continue
      }
      const status = operation.status === 'cancelling' ? operation.status : transition(operation, 'cancel')
      if (!status) continue
      const patch = { status, cancelSource: RETIRED_STUDENT_PROPOSAL }
      if (operation.status !== 'cancelling') patch.nextAttemptAt = 0
      await updateOperationInTransaction(tx, scope, id, patch)
      updated = true
    }
    return updated
  })
}

export function recoverOperations(db, accountId, classId, now, expected) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), accountId, expected)
    const operations = classId === undefined
      ? await readAccountOperations(tx, accountId)
      : await listOperationsInTransaction(tx, { accountId, classId })
    for (const operation of operations) {
      if (classId === undefined && operation.status === 'paused') {
        await updateOperationInTransaction(tx, { accountId, classId: operation.classId, clearGeneration: operation.clearGeneration }, operation.op_id, {
          status: transition(operation, 'resume'), nextAttemptAt: 0,
        })
        continue
      }
      if (operation.status !== 'sending') continue
      const status = transition(operation, 'takeover')
      if (!status) return false
      const scope = { accountId, classId: operation.classId, clearGeneration: operation.clearGeneration }
      const patch = { status }
      if (classId !== undefined) {
        patch.nextAttemptAt = now() + retryDelaySeconds(operation.attempts ?? 0) * 1000
        patch.lastCode = 'SEND_INTERRUPTED'
      }
      await updateOperationInTransaction(tx, scope, operation.op_id, patch)
    }
    return true
  })
}

const RECONNECT_CODES = new Set([
  'RESPONSE_LOST', 'UPSTREAM_UNREACHABLE', 'SERVER_BUSY', 'INTERNAL_ERROR', 'NOT_PROCESSED',
])

export function releaseConnectionBackoff(db, accountId, expected) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), accountId, expected)
    for (const operation of await readAccountOperations(tx, accountId)) {
      const { status, classId, op_id, lastCode, cancelCode, nextAttemptAt } = operation
      const code = status === 'cancelling' ? cancelCode : lastCode
      if ((status === 'queued' || status === 'cancelling') && nextAttemptAt > 0 && RECONNECT_CODES.has(code)) {
        await updateOperationInTransaction(tx, { accountId, classId, clearGeneration: operation.clearGeneration }, op_id, { nextAttemptAt: 0 })
      }
    }
  })
}

export function markSending(db, scope, ids, now, signal) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    requireAccount(login, scope.accountId, scope.login)
    if (!login.token || signal.aborted || !await isCurrentClassInTransaction(tx, scope)) return null
    const operations = await listOperationsInTransaction(tx, scope)
    if (operations[0]?.type !== 'class.create' && creationAwaitsServer(await getClassStateInTransaction(tx, scope))) {
      return { waitingForCreation: true }
    }
    // 另一分頁可能在分批的同時移出項目或要求放棄，須重核要送的是原來的前綴。
    if (ids.some((id, index) => {
      const operation = operations[index]
      return operation?.op_id !== id || operation.status !== 'queued' ||
        (operation.nextAttemptAt ?? 0) > now() || (ids.length > 1 && operation.sendIndividually)
    })) return null
    const items = []
    for (const operation of operations.slice(0, ids.length)) {
      const state = transition(operation, 'send')
      if (!state) return { invalidOpId: operation.op_id }
      items.push({
        op_id: operation.op_id,
        state,
        internalErrors: operation.consecutiveInternalErrors ?? 0,
        attempts: (operation.attempts ?? 0) + 1,
      })
    }
    for (const item of items) {
      const updated = await updateOperationInTransaction(tx, scope, item.op_id, {
        status: item.state, attempts: item.attempts,
      })
      if (!updated) throw new Error('送出前待送操作已變更')
    }
    return { items }
  })
}

export const removalActions = new Set(['remove', 'needs_attention', 'remove_and_read'])
const events = {
  retry: 'retry',
  pause: 'pause',
  wait_for_login: 'retry',
  wait_for_relay_pass: 'retry',
  wait_for_class: 'retry',
  retry_single: 'retry',
  start_cancel: 'report_unsaved',
  undecided: 'retry',
  keep: 'retry',
  keep_cancelling: 'retry',
}

function retryPatch(operation, action, status, now) {
  const patch = {
    status, nextAttemptAt: 0, lastCode: action.code, consecutiveInternalErrors: action.internalErrors,
  }
  switch (action.type) {
    case 'retry':
      patch.nextAttemptAt = now() + action.waitSeconds * 1000
      break
    case 'retry_single':
      patch.sendIndividually = true
      break
    case 'start_cancel':
      patch.cancelSource = CANCEL_SOURCE_PROGRAMMER_ERROR
      break
    case 'undecided':
    case 'keep':
    case 'keep_cancelling':
      return {
        status,
        nextAttemptAt: now() + retryDelaySeconds(operation.attempts ?? 0) * 1000,
        lastCode: action.reason ?? action.type,
      }
  }
  return patch
}

export function attentionForAction(action, now, reason = action.code) {
  const { code, programmerError, level, via, receipt, current } = action
  const attention = { reason, code, programmerError, level, via, receipt, movedAt: now() }
  if (current !== undefined) attention.current = current
  return attention
}

function avatarUpdate(operation) {
  return operation?.type === 'student.update_profile' && Object.hasOwn(operation.payload, 'avatar')
}

function retainConfirmationRejection(action, operation) {
  return action.code === 'CONFIRMATION_NOT_PENDING' &&
    ['confirmation.confirm', 'confirmation.reject'].includes(operation?.type)
}

export function queueDecisionItem(operation) {
  return {
    op_id: operation.op_id, state: operation.status,
    internalErrors: operation.consecutiveInternalErrors ?? 0, attempts: operation.attempts ?? 0,
  }
}

async function saveUndoReceipt(tx, scope, operation, receipt) {
  if (operation?.type !== 'op.undo' || receipt?.op_id !== operation.op_id ||
      !['committed', 'held'].includes(receipt.status)) return
  const target = [scope.accountId, scope.classId, operation.payload.target_op_id]
  const original = await requestResult(tx.objectStore('needsAttention').get(target))
  if (original?.reason !== CANCEL_ALREADY_SETTLED || original.undoOpId !== operation.op_id) return
  await saveNeedsAttentionInTransaction(tx, scope, original.operation, { ...original, undoReceipt: receipt })
}

async function observeClassRejection(tx, scope, operation, action, observedSeq) {
  if (action.receipt?.status !== 'rejected') return false
  const staleStatus = operation.type === CLASS_STATUS_OPERATION && action.code === 'STALE_STATE'
  if (!staleStatus && action.code !== 'CLASS_ARCHIVED') return false
  const state = await getClassStateInTransaction(tx, scope)
  const key = { class_id: scope.classId }
  const row = await requestResult(tx.objectStore('confirmedRows').get([
    scope.accountId, scope.classId, 'class', serializeEntityKey(key),
  ]))
  const known = confirmedClassStatus(state, row)
  const current = action.receipt.current
  const status = current?.value?.status
  const rev = current?.rev
  if (staleStatus && ['active', 'archived'].includes(status) && Number.isSafeInteger(rev) && rev > 0) {
    if (rev < known.rev || (rev === known.rev && status === known.status)) return false
    if (rev !== known.rev) {
      await saveClassStateInTransaction(tx, scope, { classStatusConflict: { status, rev } })
      return true
    }
  }
  if (!staleStatus && known.status === 'active' && Number.isSafeInteger(observedSeq) &&
      Math.max(state.readSyncedSeq ?? 0, state.classSummarySeq ?? 0) > observedSeq) return false
  await saveClassStateInTransaction(tx, scope, {
    classStatusReadRequired: { id: action.op_id,
      minSeq: Math.max(state.classStatusReadRequired?.minSeq ?? 0, state.seenSeq ?? 0, observedSeq ?? 0) },
  })
  return true
}

export async function prepareSettlement(tx, scope, action, applier, now, cancellation, operation) {
  const retired = operation?.cancelSource === RETIRED_STUDENT_PROPOSAL && cancellation
  const request = retired ? { ...cancellation, cancelSource: 'teacher' } : cancellation
  const settled = await resolveSettlement(tx, scope, action, applier, now, request, operation)
  if (settled) {
    if (retired && action.receipt) {
      settled.attention = attentionForAction({ ...action, programmerError: false }, now, RETIRED_STUDENT_PROPOSAL)
      if (action.receipt.status === 'committed') settled.read ??= { ...scope }
    }
    if (await observeClassRejection(tx, scope, operation, action)) {
      settled.read = { ...settled.read, ...scope, classStatus: true }
    } else if (operation.type === CLASS_STATUS_OPERATION) {
      settled.read = { ...settled.read, ...scope, classStatus: true }
    }
    if (avatarUpdate(operation) && action.receipt?.status === 'rejected') {
      settled.read = withScopeLogin(settled.read ?? { ...scope }, scope.login)
    }
    if (operation.type === quickTagsSave && action.code === 'STALE_STATE') {
      settled.read = { ...settled.read, ...scope, quickTags: true }
    }
    await saveUndoReceipt(tx, scope, operation, action.receipt)
    await observeSettlement(tx, scope, action.op_id, action.receipt?.status ?? settled.outcome,
      settled.attention?.reason ?? action.code, action.receipt, Boolean(settled.attention))
  }
  return settled
}

async function resolveSettlement(tx, scope, action, applier, now, cancellation, operation) {
  if (!removalActions.has(action.type)) return
  if (action.type === 'needs_attention') {
    return {
      attention: attentionForAction(action, now),
      outcome: action.programmerError ? 'programmer_error' : 'rejected',
    }
  }
  if (action.type === 'remove_and_read') {
    const attention = cancellation?.retainRereadRejection || retainConfirmationRejection(action, operation) || avatarUpdate(operation)
      ? attentionForAction({ ...action, programmerError: false, current: action.receipt.current }, now)
      : undefined
    return { attention, read: { ...scope }, outcome: 'rejected' }
  }

  const { receipt } = action
  if (receipt.status === 'cancelled') {
    if (cancellation && cancellation.cancelSource !== 'teacher') {
      const code = cancellation.originalCode ?? 'CANCEL_SOURCE_UNKNOWN'
      const attention = attentionForAction({ ...action, code, programmerError: true }, now)
      return { attention, outcome: 'programmer_error' }
    }
    return { outcome: 'cancelled' }
  }

  let read
  if (receipt.status === 'committed') {
    const applied = await applier.applyReceipt(tx, scope, receipt)
    if (applied.sequence === 'gap') read = { ...scope, readSinceSeq: applied.readSinceSeq }
  }
  const attention = cancellation
    ? attentionForAction({ ...action, programmerError: false }, now, CANCEL_ALREADY_SETTLED)
    : undefined
  return { attention, read, outcome: 'already_settled' }
}

export function writeReceipts(db, scope, decision, applier, now) {
  const stores = settlementStores([...SETTLE_STORES, ...applier.stores, ...accountReceiptStores(decision.actions)])
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), scope.accountId, scope.login)
    const waiting = []
    const invalidIds = []
    if (!await isCurrentClassInTransaction(tx, scope)) return { waiting, invalidIds }
    const operations = new Map((await listOperationsInTransaction(tx, scope)).map(op => [op.op_id, op]))
    let read
    let creationChanged = false
    let classStatusRead = false
    let quickTagsRead = false
    let rosterRead = false
    for (const action of decision.actions) {
      const operation = operations.get(action.op_id)
      if (!operation) continue
      const creation = await recordClassCreationAction(tx, scope, operation, action)
      creationChanged ||= creation === true
      if (creation === undefined && action.code === 'CLASS_FORBIDDEN') {
        await saveClassStateInTransaction(tx, scope, { accessDenied: true })
      }
      const removes = removalActions.has(action.type)
      // 取消意圖可能在送出後寫入。只有已保存的收據或確定無效的編號能取代這個意圖。
      if (operation.status === 'cancelling' && (!removes ||
          (action.code !== 'INVALID_OP_ID' && action.receipt?.status === 'retry') ||
          !action.receipt)) continue
      const status = transition(operation, removes ? 'settled' : events[action.type])
      if (!status) {
        invalidIds.push(action.op_id)
        continue
      }
      if (!removes) {
        const updated = await updateOperationInTransaction(tx, scope, action.op_id, retryPatch(operation, action, status, now))
        if (updated && action.type.startsWith('wait_for_')) waiting.push(action)
        continue
      }
      let attention
      if (action.type === 'remove') {
        const applied = await applier.applyReceipt(tx, scope, action.receipt)
        if (applied.sequence === 'gap') {
          read = { ...scope, readSinceSeq: Math.min(read?.readSinceSeq ?? Infinity, applied.readSinceSeq) }
        }
        const receiptStatus = action.receipt.status
        if (operation.status === 'cancelling' && (receiptStatus === 'committed' || receiptStatus === 'held')) {
          attention = attentionForAction({ ...action, programmerError: false }, now, CANCEL_ALREADY_SETTLED)
        }
      } else if (action.type === 'needs_attention') {
        attention = attentionForAction(action, now)
        if (operation.type === 'student.add' && action.receipt?.status === 'rejected' && action.code === 'INVALID_PAYLOAD') {
          attention.rosterRequiredSeq = decision.submitClassSeq
          rosterRead = true
        }
      } else if (action.type === 'remove_and_read' && (retainConfirmationRejection(action, operation) || avatarUpdate(operation))) {
        attention = attentionForAction({ ...action, programmerError: false, current: action.receipt.current }, now)
      }
      const removed = await removeOperationInTransaction(tx, scope, action.op_id, attention)
      if (removed) {
        quickTagsRead ||= operation.type === quickTagsSave && action.code === 'STALE_STATE'
        classStatusRead = await observeClassRejection(tx, scope, operation, action, decision.submitClassSeq) ||
          operation.type === CLASS_STATUS_OPERATION || classStatusRead
        await saveUndoReceipt(tx, scope, operation, action.receipt)
        await observeSettlement(tx, scope, action.op_id, action.receipt?.status ?? 'rejected',
          attention?.reason ?? action.code, action.receipt, Boolean(attention))
        if (action.type === 'remove_and_read') read ??= { ...scope }
        if (avatarUpdate(operation) && action.receipt?.status === 'rejected') read = withScopeLogin(read ?? { ...scope }, scope.login)
      }
    }
    if (decision.submitClassSeq !== undefined) {
      await applier.observeSubmitSequence(tx, scope, decision.submitClassSeq)
    }
    if (classStatusRead) read = withScopeLogin({ ...read, ...scope, classStatus: true }, scope.login)
    if (quickTagsRead) read = withScopeLogin({ ...read, ...scope, quickTags: true }, scope.login)
    if (rosterRead) {
      const state = await getClassStateInTransaction(tx, scope)
      if ((state.readSyncedSeq ?? 0) < state.seenSeq) read = withScopeLogin(read ?? { ...scope }, scope.login)
    }
    return { waiting, invalidIds, read, creationChanged }
  })
}

export function resumePaused(db, scope, opId) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), scope.accountId)
    const current = await readRequest(tx.objectStore(QUEUE_STORE).get(opId))
    if (current?.accountId !== scope.accountId || current.classId !== scope.classId || current.status !== 'paused') return false
    const status = transition(current, 'resume')
    if (!status) return false
    const resumed = await updateOperationInTransaction(tx, scope, opId, {
      status, attempts: 0, consecutiveInternalErrors: 0, nextAttemptAt: 0,
    })
    return resumed !== undefined
  })
}
