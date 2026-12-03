import { confirmedClassStatus } from '../data/class-write-policy.js'
import { sameWorkspace } from '../session/login-identity.js'
import { advanceReadSequenceInTransaction, applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { mergeQuickTagsInTransaction } from '../comments/comment-quick-tags-cache.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, isCurrentClassInTransaction, requestResult, runStorageTransaction,
  saveClassStateInTransaction, serializeEntityKey, writeClassDataInTransaction,
} from '../storage/queue-storage.js'

const STATE_STORES = ['localLogin', 'classState']
const FULL_READ_STORES = [...STATE_STORES, 'confirmedRows', 'readOperations', 'readTransactions', 'derivedState']
const STREAM_STORES = { operations: 'readOperations', transactions: 'readTransactions' }

export function writeReadTransaction(db, stores, scope, work, signal) {
  return runStorageTransaction(db, stores, 'readwrite', tx =>
    writeClassDataInTransaction(tx, scope, () => {
      signal?.throwIfAborted()
      return work(tx)
    }), { signal })
}

function latestTime(current, incoming) {
  const previousMs = Date.parse(current)
  const incomingMs = Date.parse(incoming)
  return Number.isFinite(incomingMs) && (!Number.isFinite(previousMs) || incomingMs > previousMs)
    ? incoming
    : current ?? null
}

async function storeClassObservation(tx, scope, classSeq, patch) {
  const { seenSeq, last_export_at } = await getClassStateInTransaction(tx, scope)
  if (patch && Object.hasOwn(patch, 'last_export_at')) {
    patch = { ...patch, last_export_at: latestTime(last_export_at, patch.last_export_at) }
  }
  if (patch || classSeq > seenSeq) {
    await saveClassStateInTransaction(tx, scope, { ...patch, seenSeq: Math.max(seenSeq, classSeq) })
  }
}

export function listClassStatesInTransaction(tx, accountId) {
  return requestResult(tx.objectStore('classState').index('byAccount').getAll(accountId))
}

export function startClassList(db, accountId, scope, expectedLogin, signal) {
  return runStorageTransaction(db, STATE_STORES, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    const snapshots = new Map()
    const expected = scope?.login ?? expectedLogin
    if (login?.accountId !== accountId || (expected && !sameWorkspace(expected, login)) ||
        (scope && !await isCurrentClassInTransaction(tx, scope))) return { login, snapshots }
    for (const state of await listClassStatesInTransaction(tx, accountId)) {
      const { clearGeneration, createOpId, classCreation } = state
      const order = classCreation ? (classCreation.listIssued ?? 0) + 1 : undefined
      snapshots.set(state.classId, { clearGeneration, createOpId, order, revision: classCreation?.evidenceRevision })
      if (classCreation) {
        await saveClassStateInTransaction(tx, state, { classCreation: { ...classCreation, listIssued: order } })
      }
    }
    return { login, snapshots }
  }, { signal })
}

export function storeClassListQuickTags(db, accountId, login, scope, entries, signal) {
  return runStorageTransaction(db, [...STATE_STORES, 'accountSettings'], 'readwrite', async tx => {
    if (!sameWorkspace(await getLocalLoginInTransaction(tx), login) ||
        (scope && !await isCurrentClassInTransaction(tx, scope))) return false
    signal?.throwIfAborted()
    if (entries) await mergeQuickTagsInTransaction(tx, accountId, entries)
    return true
  }, { signal })
}

function freshClassList(state, snapshot) {
  if ((snapshot?.clearGeneration ?? 0) !== (state.clearGeneration ?? 0)) return false
  if (!state.classCreation) return true
  return snapshot?.createOpId === state.createOpId && snapshot.order > (state.classCreation.listApplied ?? 0)
}

async function missingCreation(tx, state, { order, revision }) {
  const creation = { ...state.classCreation, listApplied: order }
  if (creation.listed || creation.outcome === 'committed') return { classCreation: creation }
  if (revision !== creation.evidenceRevision) return { classCreation: creation }
  const original = await requestResult(tx.objectStore('queuedOps').get(state.createOpId))
  if (creation.outcome !== 'blocked' && original?.type === 'class.create' &&
      original.accountId === state.accountId && original.classId === state.classId &&
      (original.clearGeneration ?? 0) === (state.clearGeneration ?? 0)) return { classCreation: creation }
  return {
    notCreated: true,
    classCreation: creation.outcome === 'blocked' ? creation : { ...creation, outcome: 'blocked',
      evidenceRevision: (creation.evidenceRevision ?? 0) + 1, evidence: { op_id: state.createOpId, code: 'missing_local' } },
  }
}

export function storeClassList(db, accountId, classes, readAt, login, signal, snapshots, triggerScope, serverTime, quickTags) {
  const hasServerTime = typeof serverTime === 'string' && Number.isFinite(Date.parse(serverTime))
  return runStorageTransaction(db, [...STATE_STORES, 'queuedOps', 'accountSettings'], 'readwrite', async tx => {
    if (!sameWorkspace(await getLocalLoginInTransaction(tx), login) ||
        (triggerScope && !await isCurrentClassInTransaction(tx, triggerScope))) return null
    const current = await listClassStatesInTransaction(tx, accountId)
    signal?.throwIfAborted()
    const currentByClass = new Map(current.map(state => [state.classId, state]))
    const present = new Set()
    const returned = new Set(classes.map(item => item.class_id))
    for (const item of classes) {
      const state = currentByClass.get(item.class_id) ?? { classId: item.class_id }
      const snapshot = snapshots.get(state.classId)
      if (!freshClassList(state, snapshot)) continue
      const scope = { accountId, classId: item.class_id, clearGeneration: state.clearGeneration }
      present.add(scope.classId)
      const creation = state.classCreation
      const previousRev = state.classSummaryRev ?? -1
      await storeClassObservation(tx, scope, state.clearedLocally ? 0 : item.class_seq, {
        ...((item.rev > previousRev || (item.rev === previousRev && item.class_seq >= (state.classSummarySeq ?? 0))) && {
          classSummary: item.value, classSummaryRev: item.rev, classSummarySeq: item.class_seq,
        }),
        last_export_at: item.last_export_at,
        ...(hasServerTime && { classesServerTime: latestTime(state.classesServerTime, serverTime) }),
        listedOnServer: true,
        ...(state.accessDenied && { accessDenied: false }),
        ...(creation && { notCreated: false, classCreation: {
          ...creation, listed: true, listApplied: snapshot.order,
          ...(creation.outcome === 'blocked' && { outcome: undefined, evidence: undefined }),
        } }),
        classesReadAt: readAt,
      })
    }
    const missingClassIds = []
    for (const state of current) {
      const { classId, clearGeneration } = state
      const snapshot = snapshots.get(classId)
      if (!freshClassList(state, snapshot) || returned.has(classId)) continue
      missingClassIds.push(classId)
      await saveClassStateInTransaction(tx, { accountId, classId, clearGeneration }, {
        listedOnServer: false, classesReadAt: readAt,
        ...(state.classCreation && await missingCreation(tx, state, snapshot)),
      })
    }
    signal?.throwIfAborted()
    if (quickTags) await mergeQuickTagsInTransaction(tx, accountId, quickTags)
    return { presentClassIds: [...present], missingClassIds }
  }, { signal })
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

export function completeFullRead(db, scope, classSeq, rows = [], statusRequest) {
  return writeReadTransaction(db, [...STATE_STORES, 'confirmedRows'], scope, async tx => {
    await completeReadInTransaction(tx, scope, classSeq)
    const state = await getClassStateInTransaction(tx, scope)
    const pending = state.classStatusReadRequired
    if (pending && (pending.id !== statusRequest?.id || classSeq < pending.minSeq)) return
    const incoming = rows.find(row => row.entity === 'class' && row.key.class_id === scope.classId)
    if (!incoming || !['active', 'archived'].includes(incoming.value?.status)) return
    const key = [scope.accountId, scope.classId, 'class', serializeEntityKey(incoming.key)]
    const store = tx.objectStore('confirmedRows')
    const row = await requestResult(store.get(key))
    const knownRev = Math.max(row?.rev ?? 0, state.classSummaryRev ?? 0, state.classStatusConflict?.rev ?? 0)
    if (incoming.rev < knownRev || classSeq < (state.classSummarySeq ?? 0)) return
    if (confirmedClassStatus(state, row).conflict || pending || state.classStatusConflict) {
      await requestResult(store.put({ ...row, value: incoming.value }))
      await saveClassStateInTransaction(tx, scope, {
        ...(state.classSummary && state.classSummaryRev === incoming.rev && {
          classSummary: { ...state.classSummary, status: incoming.value.status },
          classSummarySeq: classSeq,
        }),
        classStatusConflict: undefined, classStatusReadRequired: undefined,
      })
    }
  })
}

export function storeExportTime(db, scope, { class_seq, exported_at }, signal) {
  return writeReadTransaction(db, STATE_STORES, scope, tx =>
    storeClassObservation(tx, scope, class_seq, { last_export_at: exported_at }), signal)
}

export function storeExportForbidden(db, scope, signal) {
  return writeReadTransaction(db, STATE_STORES, scope, tx =>
    saveClassStateInTransaction(tx, scope, { accessDenied: true }), signal)
}
