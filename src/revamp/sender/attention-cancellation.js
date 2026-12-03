import { sameWorkspace, withScopeLogin } from "../session/login-identity.js"
import { decideReceipts } from '../queue/receipts.js'
import { accountReceiptStores } from '../data/confirmed-data.js'
import { recordClassCreationAction } from '../storage/class-creation.js'
import {
  deleteNeedsAttentionInTransaction, getLocalLoginInTransaction, isCurrentClass, isCurrentClassInTransaction, listNeedsAttentionInTransaction,
  runStorageTransaction, saveNeedsAttentionInTransaction,
} from '../storage/queue-storage.js'
import { CANCEL_PATH, requiresCancellation } from './cancellation.js'
import { committedReceiptEvent, markExpiredRequest, notify, requestFailure, requireRequestLogin, sendOperationRequest } from './request-effects.js'
import { prepareSettlement, queueDecisionItem, requireAccount, settlementStores } from './sender-storage.js'

const ATTENTION_STORES = ['localLogin', 'needsAttention', 'classState']

async function findRecord(tx, scope, opId) {
  const records = await listNeedsAttentionInTransaction(tx, scope)
  return records.find(record => record.op_id === opId)
}

export async function retryAttentionCancellation({
  db, transport, receiptApplier, clock, markRequiresLogin, markClassRequiresLogin, onReadNeeded, onSettled, onReceipt,
  onClassCreationChanged,
}, { accountId, classId, clearGeneration, login: expected }, opId) {
  const scope = { accountId, classId, ...(clearGeneration && { clearGeneration }) }
  try {
    const pending = await runStorageTransaction(db, ATTENTION_STORES, 'readonly', async tx => {
      const login = await getLocalLoginInTransaction(tx)
      const denied = requireRequestLogin(login, scope.accountId)
      if (denied) return denied
      if (expected && !sameWorkspace(expected, login)) return { kind: "account_mismatch" }
      if (!await isCurrentClassInTransaction(tx, scope)) return { kind: 'not_found' }
      const record = await findRecord(tx, scope, opId)
      if (!record) return { kind: 'not_found' }
      if (!requiresCancellation(record.reason)) return { kind: 'not_retryable', reason: record.reason }
      return { login, record }
    })
    if (!pending.record) return pending
    const bound = withScopeLogin({ ...scope }, pending.login)

    const bodyText = JSON.stringify({ class_id: scope.classId, op_id: opId })
    const result = await sendOperationRequest(transport, CANCEL_PATH, pending.login.token, bodyText, scope)
    const { actions: [action] } = decideReceipts({
      endpoint: 'cancel', single: true, result, items: [queueDecisionItem(pending.record.operation)],
    })
    if (!await isCurrentClass(db, scope)) return { kind: 'not_found' }
    await markExpiredRequest(markRequiresLogin, [action], pending.login.token, pending.login, scope, markClassRequiresLogin)

    const { result: written, read, receiptEvent, creationChanged } = await runStorageTransaction(
      db, settlementStores([...ATTENTION_STORES, ...receiptApplier.stores, ...accountReceiptStores([action])]), 'readwrite', async tx => {
        requireAccount(await getLocalLoginInTransaction(tx), scope.accountId, pending.login)
        if (!await isCurrentClassInTransaction(tx, scope)) return { result: { kind: 'not_found' } }
        const record = await findRecord(tx, scope, opId)
        if (!record) return { result: { kind: 'not_found' } }
        if (!requiresCancellation(record.reason)) return { result: { kind: 'not_retryable', reason: record.reason } }
        const creationChanged = await recordClassCreationAction(tx, scope, record.operation, action)
        const settled = await prepareSettlement(tx, scope, action, receiptApplier, clock.now, {
          cancelSource: record.cancelSource, originalCode: record.originalCode, retainRereadRejection: true,
        }, record.operation)
        const code = action.code ?? action.reason
        if (!settled) return { result: { kind: 'kept', code }, creationChanged }
        if (settled.attention) {
          await saveNeedsAttentionInTransaction(tx, scope, record.operation, { ...settled.attention, retriedCancellation: true })
        } else {
          await deleteNeedsAttentionInTransaction(tx, scope, opId)
        }
        return {
          result: { kind: 'settled', code, outcome: settled.outcome }, read: settled.read,
          receiptEvent: committedReceiptEvent(bound, record.operation, action.receipt),
          creationChanged,
        }
      },
    )
    const effectLogin = read?.classStatus || read?.quickTags ? pending.login : null
    if (read) notify(onReadNeeded, withScopeLogin(read, effectLogin))
    if (written.outcome) notify(onSettled, withScopeLogin({ ...scope, op_id: opId, outcome: written.outcome }, effectLogin))
    if (receiptEvent) notify(onReceipt, receiptEvent)
    if (creationChanged) notify(onClassCreationChanged, withScopeLogin({ ...scope }, pending.login))
    return written
  } catch (error) {
    return requestFailure(error)
  }
}
