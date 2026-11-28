import { appStore } from '../../app/app-store.js'
import { readCurrentSyncSummary } from '../../app/current-sync-summary.js'
import { applyReadRowsInTransaction, listConfirmedRows } from '../../data/confirmed-data.js'
import { createSubmissionProposal } from '../../ops/index.js'
import { storeCursorRead } from '../../read/read-storage.js'
import { listNeedsAttention, listOperations, requestResult, runStorageTransaction, saveClassState } from '../../storage/queue-storage.js'
import { DEMO_SCOPE } from '../demo/demo-class.js'
import { studentModeMount } from '../student-mode-mount.js'

export const name = 'studentMode'

async function writeRows(rows, scope = DEMO_SCOPE) {
  const db = await appStore.whenDatabaseReady()
  await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, rows))
  appStore.notifyDataChanged()
}

async function setClassState(state, scope = DEMO_SCOPE) {
  await saveClassState(await appStore.whenDatabaseReady(), scope, state)
  appStore.notifyDataChanged()
}

async function queueProposal(scope, input) {
  const db = await appStore.whenDatabaseReady()
  return createSubmissionProposal(db, scope, input, { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() })
}

async function writeStream(stream, items) {
  const db = await appStore.whenDatabaseReady()
  return storeCursorRead(db, DEMO_SCOPE, { stream, items, class_seq: 0 })
}

async function inspect(scope = DEMO_SCOPE) {
  const db = await appStore.whenDatabaseReady()
  const now = Date.now()
  const range = IDBKeyRange.bound([scope.accountId, scope.classId], [scope.accountId, scope.classId, []], false, true)
  const [queue, attention, rows, summary, [transactions, operations, derived]] = await Promise.all([
    listOperations(db, scope), listNeedsAttention(db, scope), listConfirmedRows(db, scope),
    readCurrentSyncSummary(db, scope, { now, ...appStore.getState().syncInputs }),
    runStorageTransaction(db, ['readTransactions', 'readOperations', 'derivedState'], 'readonly', tx =>
      Promise.all([
        requestResult(tx.objectStore('readTransactions').getAll(range)),
        requestResult(tx.objectStore('readOperations').getAll(range)),
        requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId])),
      ])),
  ])
  return { queue, attention, rows, summary, transactions, operations, effects: derived?.legacy_effects ?? [] }
}

export function create() {
  const { enter, leave, exitCalls } = studentModeMount
  return Object.freeze({
    enter, leave, exitCalls, writeRows, writeStream, setClassState, inspect, queueProposal, selectClass: appStore.setCurrentClass,
  })
}
