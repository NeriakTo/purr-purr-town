import { withScopeLogin } from "../session/login-identity.js"
import { chunkLookupIds } from '../queue/queue-rules.js'
import { decideReceipts } from '../queue/receipts.js'
import { accountReceiptStores } from '../data/confirmed-data.js'
import { recordClassCreationAction } from '../storage/class-creation.js'
import {
  getLocalLoginInTransaction, isCurrentClass, isCurrentClassInTransaction, listOperationsInTransaction, removeOperationInTransaction, runStorageTransaction,
} from '../storage/queue-storage.js'
import { committedReceiptEvent, markExpiredRequest, notify, requestFailure, requireRequestLogin, sendOperationRequest } from './request-effects.js'
import {
  prepareSettlement, QUEUE_WRITE_STORES, queueDecisionItem, removalActions, requireAccount, SETTLE_STORES, transition,
} from './sender-storage.js'

const LOOKUP_PATH = '/api/v2/ops/lookup'

function readBatch(db, scope, ids) {
  return runStorageTransaction(db, QUEUE_WRITE_STORES, 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    const denied = requireRequestLogin(login, scope.accountId)
    if (denied) return denied
    if (scope.login) requireAccount(login, scope.accountId, scope.login)
    if (!await isCurrentClassInTransaction(tx, scope)) return { login, items: [] }
    const operations = new Map((await listOperationsInTransaction(tx, scope)).map(op => [op.op_id, op]))
    return { login, items: ids.filter(id => operations.has(id)).map(id => queueDecisionItem(operations.get(id))) }
  })
}

const missing = op_id => ({ op_id, kind: 'not_found' })

function resultMetadata(action) {
  const metadata = { code: action.code ?? action.reason ?? null }
  if (action.receipt) metadata.status = action.receipt.status
  if (action.receipt && Object.hasOwn(action.receipt, 'op_type')) metadata.op_type = action.receipt.op_type
  return metadata
}

function earliestRead(current, proposed) {
  if (!current || !proposed) return current ?? proposed
  const earliest = (proposed.readSinceSeq ?? Infinity) < (current.readSinceSeq ?? Infinity) ? proposed : current
  return withScopeLogin({ ...earliest, ...((current.classStatus || proposed.classStatus) && { classStatus: true }),
    ...((current.quickTags || proposed.quickTags) && { quickTags: true }) }, current.login ?? proposed.login)
}

function writeLookup({ db, receiptApplier, clock }, scope, actions) {
  const stores = [...new Set([...SETTLE_STORES, ...receiptApplier.stores, ...accountReceiptStores(actions)])]
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    requireAccount(await getLocalLoginInTransaction(tx), scope.accountId, scope.login)
    if (!await isCurrentClassInTransaction(tx, scope)) return { results: [], receiptEvents: new Map() }
    const operations = new Map((await listOperationsInTransaction(tx, scope)).map(op => [op.op_id, op]))
    const results = []
    const receiptEvents = new Map()
    let read
    let creationChanged = false
    for (const action of actions) {
      const { op_id: opId } = action
      const operation = operations.get(opId)
      const metadata = resultMetadata(action)
      if (!operation) {
        const { op_type } = metadata
        results.push(op_type === undefined ? missing(opId) : { ...missing(opId), op_type })
        continue
      }
      if (operation.type === 'class.create' && action.receipt?.op_type != null && action.receipt.op_type !== operation.type) {
        results.push({ op_id: opId, kind: 'undecided', ...metadata })
        continue
      }
      if (await recordClassCreationAction(tx, scope, operation, action)) creationChanged = true
      if (!removalActions.has(action.type)) {
        const kind = action.type === 'undecided' ? 'undecided' : 'kept'
        results.push({ op_id: opId, kind, ...metadata })
        continue
      }
      if (!transition(operation, 'settled')) {
        results.push({ op_id: opId, kind: 'invalid_transition', ...metadata })
        continue
      }

      const cancellation = operation.status === 'cancelling'
        ? { cancelSource: operation.cancelSource, originalCode: operation.lastCode }
        : undefined
      const settled = await prepareSettlement(tx, scope, action, receiptApplier, clock.now, cancellation, operation)
      await removeOperationInTransaction(tx, scope, opId, settled.attention)
      operations.delete(opId)
      read = earliestRead(read, settled.read)
      results.push({ op_id: opId, kind: 'settled', outcome: settled.outcome, ...metadata })
      const event = committedReceiptEvent(scope, operation, action.receipt)
      if (event) receiptEvents.set(opId, event)
    }
    return { results, read, receiptEvents, creationChanged }
  })
}

export async function lookupOperations(context, { accountId, classId, clearGeneration, login }, opIds) {
  let scope = withScopeLogin({ accountId, classId, ...(clearGeneration && { clearGeneration }) }, login)
  const { db, transport, markRequiresLogin, markClassRequiresLogin, onReadNeeded, onSettled, onReceipt, onClassCreationChanged } = context
  const results = []
  try {
    for (const ids of chunkLookupIds(opIds)) {
      const batch = await readBatch(db, scope, ids)
      if (!batch.items) return { ...batch, results }
      scope = withScopeLogin({ accountId, classId, ...(clearGeneration && { clearGeneration }) }, batch.login)
      if (!batch.items.length) {
        results.push(...ids.map(missing))
        continue
      }

      const requested = batch.items.map(item => item.op_id)
      const bodyText = JSON.stringify({ class_id: scope.classId, op_ids: requested })
      const result = await sendOperationRequest(transport, LOOKUP_PATH, batch.login.token, bodyText, scope)
      const { actions } = decideReceipts({ endpoint: 'lookup', items: batch.items, single: false, result })
      if (!await isCurrentClass(db, scope)) return { kind: 'complete', results: [...results, ...ids.map(missing)] }
      await markExpiredRequest(markRequiresLogin, actions, batch.login.token, batch.login, scope, markClassRequiresLogin)
      const written = await writeLookup(context, scope, actions)

      const effectLogin = written.creationChanged || written.read?.classStatus || written.read?.quickTags ? scope.login : written.read?.login
      if (written.read) notify(onReadNeeded, withScopeLogin(written.read, effectLogin))
      if (written.creationChanged) notify(onClassCreationChanged, scope)
      for (const item of written.results) {
        const event = written.receiptEvents.get(item.op_id)
        if (item.outcome) notify(onSettled, withScopeLogin({ ...scope, op_id: item.op_id, outcome: item.outcome }, event?.login ?? effectLogin))
        if (event) notify(onReceipt, event)
      }
      let index = 0
      for (const id of ids) {
        results.push(id === written.results[index]?.op_id ? written.results[index++] : missing(id))
      }
    }
    return { kind: 'complete', results }
  } catch (error) {
    return { ...requestFailure(error), results }
  }
}
