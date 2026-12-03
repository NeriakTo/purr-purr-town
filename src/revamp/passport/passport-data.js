import { classNotCreated, classWriteMessages, classWritePolicy } from '../data/class-write-policy.js'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { readCorrectionResults } from '../correction/correction-results.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { createOperationBatch, projectors } from '../ops/index.js'
import { listReadOperationsInTransaction } from '../read/read-queries.js'
import { withTaskAssignments } from '../read/task-assignments.js'
import { sameWorkspace } from '../session/login-identity.js'
import { sendOperationRequest } from '../sender/request-effects.js'
import {
  getClassStateInTransaction, getLocalLogin, getLocalLoginInTransaction, isCurrentClassInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, requestResult, runStorageTransaction,
} from '../storage/queue-storage.js'
import { historyExtraStores, loadHistoryGuards } from '../village-history/history-data.js'

const STORES = ['confirmedRows', 'queuedOps', 'needsAttention', 'classState', 'localLogin', 'derivedState', 'readOperations']
const LEDGER_STORES = ['readTransactions']
const fallbackOptions = { randomUUID: () => globalThis.crypto.randomUUID(), now: Date.now }
const writes = new Set()

function subscribeConnection(notify) {
  window.addEventListener('online', notify)
  window.addEventListener('offline', notify)
  return () => {
    window.removeEventListener('online', notify)
    window.removeEventListener('offline', notify)
  }
}

const deviceOffline = () => navigator.onLine === false

export function usePassportOffline() {
  const offline = useSyncExternalStore(subscribeConnection, deviceOffline)
  return useAppState().syncInputs.offline || offline
}

export function sameScope(a, b) {
  return Boolean(a && b && a.accountId === b.accountId && a.classId === b.classId)
}

export function activePassport(db, scope) {
  const current = appStore.getState()
  return db === current.db && sameScope(scope, current.scope) && current.login?.accountId === scope.accountId
}

function activePassportEdit(db, scope) {
  const { scope: current, login } = appStore.getState()
  return activePassport(db, scope) && (scope.clearGeneration ?? 0) === (current.clearGeneration ?? 0) &&
    (!scope.login || sameWorkspace(scope.login, login))
}

export async function currentPassportEdit(db, scope) {
  if (!activePassportEdit(db, scope)) return false
  return runStorageTransaction(db, ['localLogin', 'classState'], 'readonly', async tx => {
    const [login, current] = await Promise.all([getLocalLoginInTransaction(tx), isCurrentClassInTransaction(tx, scope)])
    return current && login?.accountId === scope.accountId && (!scope.login || sameWorkspace(scope.login, login)) &&
      activePassportEdit(db, scope)
  })
}

async function readPassportRows(tx, scope) {
  const [confirmed, queue, attention, state, login, derived, operations] = await Promise.all([
    listConfirmedRowsInTransaction(tx, scope), listOperationsInTransaction(tx, scope),
    listNeedsAttentionInTransaction(tx, scope), getClassStateInTransaction(tx, scope),
    getLocalLoginInTransaction(tx), requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId])),
    listReadOperationsInTransaction(tx, scope),
  ])
  if (login?.accountId !== scope.accountId || (scope.login && !sameWorkspace(scope.login, login)) ||
      (state.clearGeneration ?? 0) !== (scope.clearGeneration ?? 0)) return null
  const projected = withLocalClassCreation(queue, state)
  const { rows } = projectRows(confirmed, projected, projectors)
  const policy = classWritePolicy(state, confirmed.find(row => row.entity === 'class'), queue)
  return { confirmed, rows: withTaskAssignments(rows, confirmed, queue, operations, state), queue, operations, attention, state,
    writeReason: policy.reason, writeCode: policy.code,
    effects: derived?.legacy_effects ?? [], readSequence: derived?.class_seq }
}

function readStream(tx, store, index, prefix) {
  const range = IDBKeyRange.bound(prefix, [...prefix, []], false, true)
  return requestResult(tx.objectStore(store).index(index).getAll(range))
}

async function readPassportWithLedger(tx, scope, studentId) {
  const prefix = [scope.accountId, scope.classId]
  const [data, transactions] = await Promise.all([
    readPassportRows(tx, scope),
    readStream(tx, 'readTransactions', 'byStudentTime', [...prefix, studentId]),
  ])
  return data && { ...data, transactions }
}

export async function readPassport(db, scope, studentId) {
  const [snapshot, correctionBatches] = await Promise.all([
    runStorageTransaction(db, [...STORES, ...LEDGER_STORES, ...historyExtraStores], 'readonly', async tx => {
      const data = await readPassportWithLedger(tx, scope, studentId)
      return data && { ...data, ...await loadHistoryGuards(tx, scope, data) }
    }),
    readCorrectionResults(db, scope),
  ])
  return snapshot && { ...snapshot, correctionBatches }
}

export async function lookupPassportCorrectionReceipt(db, scope, opId) {
  const transport = getSyncRuntime()?.getTransport()
  if (!transport || deviceOffline() || !activePassport(db, scope)) return
  const login = await getLocalLogin(db)
  if (!login?.token || login.accountId !== scope.accountId || !activePassport(db, scope)) return
  const reply = await sendOperationRequest(transport, '/api/v2/ops/lookup', login.token,
    JSON.stringify({ class_id: scope.classId, op_ids: [opId] }))
  if (reply.kind !== 'http' || reply.status !== 200 || !activePassport(db, scope)) return
  const results = JSON.parse(reply.bodyText)?.results
  if (Array.isArray(results)) return results.find(receipt => receipt.op_id === opId)
}

export function usePassportData(db, scope, studentId, refresh) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState()
  useEffect(() => {
    if (!db || !scope) return undefined
    let active = true
    readPassport(db, scope, studentId).then(
      value => { if (active) setData(value && { ...value, dataVersion }) },
      () => { if (active) setData(null) },
    )
    return () => { active = false }
  }, [db, scope, studentId, dataVersion, refresh])
  return data
}

export function usePassportSettlements(scope) {
  const [events, setEvents] = useState({})
  useEffect(() => {
    const runtime = getSyncRuntime()
    const store = event => {
      if (!sameScope(scope, event)) return
      setEvents(previous => ({ ...previous, [event.op_id]: { ...previous[event.op_id], ...event } }))
    }
    const stopSettled = runtime?.subscribeSettled(store)
    const stopReceipt = runtime?.subscribeReceipt(event => store({
      ...event, warnings: event.warnings, receivedAt: Date.now(), outcome: 'committed',
    }))
    return () => { stopSettled?.(); stopReceipt?.() }
  }, [scope])
  return events
}

function operationResult(result) {
  if (result.kind === 'storage_error' && result.code === 'CLASS_NOT_CREATED') return { kind: 'not_created' }
  return result.kind === 'created' ? { kind: 'created', operations: result.operations ?? [result.operation] } : result
}

function wake(runtime) {
  appStore.notifyDataChanged()
  runtime?.wake()
}

export async function writePassport({ db, scope, studentId, plan, single, requiresConnection = false,
  includeLedger = false, includeCorrections = false, taskContext, editing = false }) {
  const key = JSON.stringify(['passport', scope.accountId, scope.classId, studentId])
  if (writes.has(key)) return { kind: 'busy' }
  writes.add(key)
  const runtime = getSyncRuntime()
  let rejected
  const isCurrent = taskContext?.isActive ?? (() => editing ? activePassportEdit(db, scope) : activePassport(db, scope))
  const extra = [...(includeLedger ? LEDGER_STORES : []), ...(taskContext ? historyExtraStores : [])]
  const stores = [...STORES, ...extra]
  const readRows = tx => includeLedger ? readPassportWithLedger(tx, scope, studentId) : readPassportRows(tx, scope)
  const withGuards = async (tx, data) => data && taskContext ? { ...data, ...await loadHistoryGuards(tx, scope, data) } : data
  const read = () => runStorageTransaction(db, stores, 'readonly', async tx => withGuards(tx, await readRows(tx)))
  const build = async () => {
    if (!isCurrent()) return { kind: 'changed' }
    const [result, correctionBatches] = await Promise.all([
      read(),
      includeCorrections ? readCorrectionResults(db, scope) : [],
    ])
    if (!result || !isCurrent()) return { kind: 'changed' }
    if (result.writeReason) {
      return { kind: classNotCreated(result.state) ? 'not_created' : editing ? result.writeCode : 'changed' }
    }
    const prepared = plan(includeCorrections ? { ...result, correctionBatches } : result)
    if (prepared.kind !== 'ready' || !prepared.items.length) return prepared

    const options = runtime?.operationOptions ?? fallbackOptions
    const checkedOptions = {
      ...options,
      randomUUID: () => {
        if (!isCurrent()) throw new Error('班級已切換')
        return options.randomUUID()
      },
      isConnectionReady: () => globalThis.navigator?.onLine === true && options.isConnectionReady?.() === true,
    }
    const [first] = prepared.items
    const resultOfWrite = single
      ? await single(db, scope, first.input, checkedOptions)
      : await createOperationBatch(db, scope, prepared.items, {
        ...checkedOptions,
        extraStores: ['needsAttention', 'derivedState', 'readOperations', ...extra],
        async afterCreateInTransaction(tx, scope, operations) {
          const saved = await readRows(tx)
          if (!saved || !isCurrent()) {
            rejected = { kind: 'changed' }
            throw new Error('班級已切換')
          }
          const ids = new Set(operations.map(operation => operation.op_id))
          const priorQueue = saved.queue.filter(operation => !ids.has(operation.op_id))
          const { rows } = projectRows(saved.confirmed, priorQueue, projectors)
          const verified = plan(await withGuards(tx, { ...saved, queue: priorQueue,
            rows: withTaskAssignments(rows, saved.confirmed, priorQueue, saved.operations, saved.state) }))
          if (verified.kind !== 'ready' || JSON.stringify(prepared.items) !== JSON.stringify(verified.items)) {
            rejected = verified.kind === 'ready' ? { kind: 'changed' } : verified
            throw new Error('資料已更新')
          }
        },
      })
    if (resultOfWrite.kind === 'created') wake(runtime)
    if (editing && resultOfWrite.code !== 'CLASS_NOT_CREATED' && classWriteMessages[resultOfWrite.code]) {
      return { kind: resultOfWrite.code }
    }
    return operationResult(resultOfWrite)
  }
  try {
    if (!isCurrent()) return { kind: 'changed' }
    if (requiresConnection && !(await refreshPassport(runtime, scope))) return { kind: 'connection_required' }
    const locks = globalThis.navigator?.locks
    return await (locks ? locks.request(key, { ifAvailable: true }, lock => lock ? build() : { kind: 'busy' }) : build())
  } catch {
    return rejected ?? { kind: 'save_failed' }
  } finally {
    writes.delete(key)
  }
}

export function refreshPassport(runtime, scope) {
  if (!globalThis.navigator?.onLine || !runtime) return Promise.resolve(false)
  // 透過同步層重讀。必須看到本次請求到達成功狀態，不能沿用上一次的連線旗標。
  return new Promise(resolve => {
    const finish = ready => {
      clearTimeout(timer)
      unsubscribe()
      resolve(ready)
    }
    const timer = setTimeout(() => finish(false), 8000)
    const unsubscribe = runtime.subscribeReadState(event => {
      if (!sameScope(scope, event)) return
      if (event.status === 'idle' && !event.pending && event.result?.kind === 'success') finish(true)
      else if (event.status === 'paused' || event.status === 'backoff') finish(false)
    })
    if (!runtime.requestRead(scope)) finish(false)
  })
}
