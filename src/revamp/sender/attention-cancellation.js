import { sameWorkspace } from "../session/login-identity.js"
import { decideReceipts } from '../queue/receipts.js'
import {
  deleteNeedsAttentionInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  runStorageTransaction, saveNeedsAttentionInTransaction,
} from '../storage/queue-storage.js'
import { CANCEL_PATH, requiresCancellation } from './cancellation.js'
import { committedReceiptEvent, markExpiredRequest, notify, requestFailure, requireRequestLogin, sendOperationRequest } from './request-effects.js'
import { prepareSettlement, queueDecisionItem, requireAccount, settlementStores } from './sender-storage.js'

const ATTENTION_STORES = ['localLogin', 'needsAttention']

async function findRecord(tx, scope, opId) {
  const records = await listNeedsAttentionInTransaction(tx, scope)
  return records.find(record => record.op_id === opId)
}

export async function retryAttentionCancellation({
  db, transport, receiptApplier, clock, markRequiresLogin, onReadNeeded, onSettled, onReceipt,
}, { accountId, classId, login: expected }, opId) {
  const scope = { accountId, classId }
  try {
    const pending = await runStorageTransaction(db, ATTENTION_STORES, 'readonly', async tx => {
      const login = await getLocalLoginInTransaction(tx)
      const denied = requireRequestLogin(login, scope.accountId)
      if (denied) return denied
      if (expected && !sameWorkspace(expected, login)) return { kind: "account_mismatch" }
      const record = await findRecord(tx, scope, opId)
      if (!record) return { kind: 'not_found' }
      if (!requiresCancellation(record.reason)) return { kind: 'not_retryable', reason: record.reason }
      return { login, record }
    })
    if (!pending.record) return pending

    const bodyText = JSON.stringify({ class_id: scope.classId, op_id: opId })
    const result = await sendOperationRequest(transport, CANCEL_PATH, pending.login.token, bodyText)
    const { actions: [action] } = decideReceipts({
      endpoint: 'cancel', single: true, result, items: [queueDecisionItem(pending.record.operation)],
    })
    await markExpiredRequest(markRequiresLogin, [action], pending.login.token, pending.login)

    const { result: written, read, receiptEvent } = await runStorageTransaction(
      db, settlementStores([...ATTENTION_STORES, ...receiptApplier.stores]), 'readwrite', async tx => {
        requireAccount(await getLocalLoginInTransaction(tx), scope.accountId, pending.login)
        const record = await findRecord(tx, scope, opId)
        if (!record) return { result: { kind: 'not_found' } }
        if (!requiresCancellation(record.reason)) return { result: { kind: 'not_retryable', reason: record.reason } }
        const settled = await prepareSettlement(tx, scope, action, receiptApplier, clock.now, {
          cancelSource: record.cancelSource, originalCode: record.originalCode, retainRereadRejection: true,
        }, record.operation)
        const code = action.code ?? action.reason
        if (!settled) return { result: { kind: 'kept', code } }
        if (settled.attention) {
          await saveNeedsAttentionInTransaction(tx, scope, record.operation, { ...settled.attention, retriedCancellation: true })
        } else {
          await deleteNeedsAttentionInTransaction(tx, scope, opId)
        }
        return {
          result: { kind: 'settled', code, outcome: settled.outcome }, read: settled.read,
          receiptEvent: committedReceiptEvent(scope, record.operation, action.receipt),
        }
      },
    )
    if (read) notify(onReadNeeded, read)
    if (written.outcome) notify(onSettled, { ...scope, op_id: opId, outcome: written.outcome })
    if (receiptEvent) notify(onReceipt, receiptEvent)
    return written
  } catch (error) {
    return requestFailure(error)
  }
}
