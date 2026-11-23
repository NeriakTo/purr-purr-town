import { advanceReadSequenceInTransaction, applyReadRowsInTransaction } from '../data/confirmed-data.js'
import {
  getClassStateInTransaction, requestResult, runStorageTransaction,
  saveClassStateInTransaction, writeClassDataInTransaction,
} from '../storage/queue-storage.js'

const STATE_STORES = ['localLogin', 'classState']
const FULL_READ_STORES = [...STATE_STORES, 'confirmedRows', 'readOperations', 'readTransactions', 'derivedState']
const STREAM_STORES = { operations: 'readOperations', transactions: 'readTransactions' }

export function writeReadTransaction(db, stores, scope, work) {
  return runStorageTransaction(db, stores, 'readwrite', tx =>
    writeClassDataInTransaction(tx, scope, () => work(tx)))
}

async function observeSequence(tx, scope, classSeq, patch) {
  const { seenSeq } = await getClassStateInTransaction(tx, scope)
  if (patch || classSeq > seenSeq) {
    await saveClassStateInTransaction(tx, scope, { ...patch, seenSeq: Math.max(seenSeq, classSeq) })
  }
}

export function listClassStatesInTransaction(tx, accountId) {
  return requestResult(tx.objectStore('classState').index('byAccount').getAll(accountId))
}

export function storeClassList(db, accountId, classes, readAt) {
  return writeReadTransaction(db, STATE_STORES, { accountId }, async tx => {
    const current = await listClassStatesInTransaction(tx, accountId)
    const present = new Set()
    for (const item of classes) {
      const scope = { accountId, classId: item.class_id }
      present.add(scope.classId)
      await observeSequence(tx, scope, item.class_seq, {
        classSummary: item.value,
        classSummaryRev: item.rev,
        last_export_at: item.last_export_at,
        listedOnServer: true,
        classesReadAt: readAt,
      })
    }
    const missingClassIds = []
    for (const { classId } of current) {
      if (present.has(classId)) continue
      missingClassIds.push(classId)
      await saveClassStateInTransaction(tx, { accountId, classId }, {
        listedOnServer: false, classesReadAt: readAt,
      })
    }
    return { presentClassIds: [...present], missingClassIds }
  })
}

async function storeStream(tx, scope, stream, items) {
  const store = tx.objectStore(STREAM_STORES[stream])
  for (const item of items) await requestResult(store.put({ ...item, ...scope }))
}

async function storeDerivedState(tx, scope, { legacy_effects, payroll, agent_batches }) {
  const store = tx.objectStore('derivedState')
  const current = await requestResult(store.get([scope.accountId, scope.classId]))
  const effects = new Map(current?.legacy_effects.map(effect => [effect.effect_id, effect]))
  for (const effect of legacy_effects) effects.set(effect.effect_id, effect)
  await requestResult(store.put({ ...scope, legacy_effects: [...effects.values()], payroll, agent_batches }))
}

export function storeClassRead(db, scope, body, hasPages) {
  return writeReadTransaction(db, FULL_READ_STORES, scope, async tx => {
    await applyReadRowsInTransaction(tx, scope, body.rows)
    await storeStream(tx, scope, 'transactions', hasPages ? body.transactions.items : body.transactions)
    await storeStream(tx, scope, 'operations', hasPages ? body.operations.items : body.operations)
    await storeDerivedState(tx, scope, body)
    if (hasPages) await observeSequence(tx, scope, body.class_seq)
    else await advanceReadSequenceInTransaction(tx, scope, body.class_seq)
  })
}

export function storeCursorRead(db, scope, { stream, items, class_seq }) {
  return writeReadTransaction(db, [...STATE_STORES, STREAM_STORES[stream]], scope, async tx => {
    await storeStream(tx, scope, stream, items)
    await observeSequence(tx, scope, class_seq)
  })
}

export function completeFullRead(db, scope, classSeq) {
  return runStorageTransaction(db, STATE_STORES, 'readwrite', tx =>
    advanceReadSequenceInTransaction(tx, scope, classSeq))
}

export function storeExportTime(db, scope, { class_seq, exported_at }) {
  return writeReadTransaction(db, STATE_STORES, scope, tx =>
    observeSequence(tx, scope, class_seq, { last_export_at: exported_at }))
}
