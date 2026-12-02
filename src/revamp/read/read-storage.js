import { sameLogin } from '../session/session.js'
import { advanceReadSequenceInTransaction, applyReadRowsInTransaction } from '../data/confirmed-data.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, requestResult, runStorageTransaction,
  saveClassStateInTransaction, writeClassDataInTransaction,
} from '../storage/queue-storage.js'

const STATE_STORES = ['localLogin', 'classState']
const FULL_READ_STORES = [...STATE_STORES, 'confirmedRows', 'readOperations', 'readTransactions', 'derivedState']
const STREAM_STORES = { operations: 'readOperations', transactions: 'readTransactions' }

export function writeReadTransaction(db, stores, scope, work) {
  return runStorageTransaction(db, stores, 'readwrite', tx =>
    writeClassDataInTransaction(tx, scope, () => work(tx)))
}

function latestExportTime(current, incoming) {
  const previousMs = Date.parse(current)
  const incomingMs = Date.parse(incoming)
  return Number.isFinite(incomingMs) && (!Number.isFinite(previousMs) || incomingMs > previousMs)
    ? incoming
    : current ?? null
}

async function storeClassObservation(tx, scope, classSeq, patch) {
  const { seenSeq, last_export_at } = await getClassStateInTransaction(tx, scope)
  if (patch && Object.hasOwn(patch, 'last_export_at')) {
    patch = { ...patch, last_export_at: latestExportTime(last_export_at, patch.last_export_at) }
  }
  if (patch || classSeq > seenSeq) {
    await saveClassStateInTransaction(tx, scope, { ...patch, seenSeq: Math.max(seenSeq, classSeq) })
  }
}

export function listClassStatesInTransaction(tx, accountId) {
  return requestResult(tx.objectStore('classState').index('byAccount').getAll(accountId))
}

export function storeClassList(db, accountId, classes, readAt, login, signal, generations) {
  return writeReadTransaction(db, STATE_STORES, { accountId }, async tx => {
    const current = await listClassStatesInTransaction(tx, accountId)
    if (!sameLogin(await getLocalLoginInTransaction(tx), login)) return null
    signal?.throwIfAborted()
    const currentByClass = new Map(current.map(state => [state.classId, state]))
    const fresh = state => !generations || (generations.get(state.classId) ?? 0) === (state.clearGeneration ?? 0)
    const present = new Set()
    for (const item of classes) {
      const state = currentByClass.get(item.class_id) ?? { classId: item.class_id }
      if (!fresh(state)) continue
      const scope = { accountId, classId: item.class_id, clearGeneration: state.clearGeneration }
      present.add(scope.classId)
      await storeClassObservation(tx, scope, state.clearedLocally ? 0 : item.class_seq, {
        classSummary: item.value,
        classSummaryRev: item.rev,
        last_export_at: item.last_export_at,
        listedOnServer: true,
        ...(state.accessDenied && { accessDenied: false }),
        classesReadAt: readAt,
      })
    }
    const missingClassIds = []
    for (const state of current) {
      const { classId, clearGeneration } = state
      if (!fresh(state) || present.has(classId)) continue
      missingClassIds.push(classId)
      await saveClassStateInTransaction(tx, { accountId, classId, clearGeneration }, {
        listedOnServer: false, classesReadAt: readAt,
      })
    }
    signal?.throwIfAborted()
    return { presentClassIds: [...present], missingClassIds }
  })
}

async function storeStream(tx, scope, stream, items) {
  const store = tx.objectStore(STREAM_STORES[stream])
  const { accountId, classId } = scope
  for (const item of items) await requestResult(store.put({ ...item, accountId, classId }))
}

async function storeDerivedState(tx, scope, { class_seq, legacy_effects, payroll, agent_batches }, hasPages) {
  const store = tx.objectStore('derivedState')
  const current = await requestResult(store.get([scope.accountId, scope.classId]))
  if (class_seq < current?.class_seq) return
  const previousEffects = hasPages ? [] : current?.legacy_effects ?? []
  const effects = new Map(previousEffects.map(effect => [effect.effect_id, effect]))
  for (const effect of legacy_effects) effects.set(effect.effect_id, effect)
  await requestResult(store.put({ accountId: scope.accountId, classId: scope.classId, class_seq,
    legacy_effects: [...effects.values()], payroll, agent_batches }))
}

async function completeReadInTransaction(tx, scope, classSeq) {
  await advanceReadSequenceInTransaction(tx, scope, classSeq)
  const { readSyncedSeq = 0 } = await getClassStateInTransaction(tx, scope)
  await saveClassStateInTransaction(tx, scope, { readSyncedSeq: Math.max(readSyncedSeq, classSeq) })
}

export function storeClassRead(db, scope, body, hasPages) {
  return writeReadTransaction(db, FULL_READ_STORES, scope, async tx => {
    await applyReadRowsInTransaction(tx, scope, body.rows)
    await storeStream(tx, scope, 'transactions', hasPages ? body.transactions.items : body.transactions)
    await storeStream(tx, scope, 'operations', hasPages ? body.operations.items : body.operations)
    await storeDerivedState(tx, scope, body, hasPages)
    if (hasPages) await storeClassObservation(tx, scope, body.class_seq,
      scope.clearGeneration ? { clearedLocally: false } : undefined)
    else await completeReadInTransaction(tx, scope, body.class_seq)
  })
}

export function storeCursorRead(db, scope, { stream, items, class_seq }) {
  return writeReadTransaction(db, [...STATE_STORES, STREAM_STORES[stream]], scope, async tx => {
    await storeStream(tx, scope, stream, items)
    await storeClassObservation(tx, scope, class_seq)
  })
}

export function completeFullRead(db, scope, classSeq) {
  return writeReadTransaction(db, STATE_STORES, scope, tx =>
    completeReadInTransaction(tx, scope, classSeq))
}

export function storeExportTime(db, scope, { class_seq, exported_at }) {
  return writeReadTransaction(db, STATE_STORES, scope, tx =>
    storeClassObservation(tx, scope, class_seq, { last_export_at: exported_at }))
}
