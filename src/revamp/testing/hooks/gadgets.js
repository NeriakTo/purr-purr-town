import { appStore } from '../../app/app-store.js'
import { readCurrentSyncSummary } from '../../app/current-sync-summary.js'
import { dialogStack } from '../../app/dialog-stack.js'
import { applyReadRowsInTransaction } from '../../data/confirmed-data.js'
import {
  getClassState, listNeedsAttention, listOperations, requestResult, runStorageTransaction, saveClassStateInTransaction,
} from '../../storage/queue-storage.js'

export const name = 'gadgets'

async function replaceStudents(students, { scope = appStore.getCurrentClass(), notCreated = false } = {}) {
  const db = await appStore.whenDatabaseReady()
  await runStorageTransaction(db, ['localLogin', 'classState', 'confirmedRows'], 'readwrite', async tx => {
    const store = tx.objectStore('confirmedRows')
    const keys = await requestResult(store.index('byClassEntity').getAllKeys([scope.accountId, scope.classId, 'student']))
    for (const key of keys) await requestResult(store.delete(key))
    await applyReadRowsInTransaction(tx, scope, students)
    if (notCreated) await saveClassStateInTransaction(tx, scope, { notCreated })
  })
  appStore.notifyDataChanged()
}

async function snapshot(now = Date.now()) {
  const { db, scope, syncInputs } = appStore.getState()
  const [queuedOps, needsAttention, summary, classState] = await Promise.all([
    listOperations(db, scope), listNeedsAttention(db, scope),
    readCurrentSyncSummary(db, scope, { ...syncInputs, now }),
    getClassState(db, scope),
  ])
  return { queuedOps, needsAttention, summary, notCreated: classState.notCreated }
}

export function create() {
  return Object.freeze({
    replaceStudents,
    snapshot,
    stack: () => dialogStack.getStack().map(({ id, key }) => ({ id, key })),
  })
}
