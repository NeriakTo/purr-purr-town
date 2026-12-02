import { appStore } from '../../app/app-store.js'
import { readCurrentSyncSummary } from '../../app/current-sync-summary.js'
import { applyReadRowsInTransaction, listConfirmedRows } from '../../data/confirmed-data.js'
import { buildTodayTasks } from '../../today/today-model.js'
import { readAssignmentRows } from '../../read/use-assignment-rows.js'
import { createSubmissionStatus, projectors } from '../../ops/index.js'
import { storeCursorRead } from '../../read/read-storage.js'
import { modeKey } from '../../student-mode/student-mode-session.js'
import { saveDeviceSetting, listNeedsAttention, listOperations, requestResult, runStorageTransaction, saveClassState } from '../../storage/queue-storage.js'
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

async function queueStatus(scope, input) {
  const db = await appStore.whenDatabaseReady()
  return createSubmissionStatus(db, scope, input, { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() })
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

async function assignmentRoster(scope, date) {
  const db = await appStore.whenDatabaseReady()
  const { rows } = await readAssignmentRows(db, scope, projectors)
  return buildTodayTasks({ rows, date }).form
}

export function create() {
  const { leave, exitCalls } = studentModeMount
  async function enter() {
    const db = await appStore.whenDatabaseReady()
    const scope = appStore.getCurrentClass()
    const mode = { ...scope, status: 'active', id: globalThis.crypto.randomUUID() }
    await saveDeviceSetting(db, modeKey, mode)
    studentModeMount.enter(mode)
  }
  async function close() {
    const db = await appStore.whenDatabaseReady()
    await saveDeviceSetting(db, modeKey, null)
    leave()
  }
  return Object.freeze({
    enter, leave: close, exitCalls, assignmentRoster, writeRows, writeStream, setClassState, inspect, queueStatus, selectClass: appStore.setCurrentClass,
  })
}
