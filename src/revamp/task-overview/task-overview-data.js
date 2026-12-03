import { classWritePolicy } from '../data/class-write-policy.js'
import { useEffect, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { projectors } from '../ops/index.js'
import { listReadOperationsInTransaction } from '../read/read-queries.js'
import { withTaskAssignments } from '../read/task-assignments.js'
import { getLocalSessionState } from '../session/session.js'
import { sameWorkspace } from '../session/login-identity.js'
import { historyExtraStores, loadHistoryGuards } from '../village-history/history-data.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listOperationsInTransaction,
  requestResult, runStorageTransaction,
} from '../storage/queue-storage.js'
import { buildTaskOverview } from './task-overview-model.js'

export const OVERVIEW_STORES = ['localLogin', 'confirmedRows', 'queuedOps', 'classState', 'derivedState', 'readOperations']

export function activeOverviewClass(db, scope) {
  const current = appStore.getState()
  return Boolean(db && scope && current.db === db && current.scope === scope &&
    current.login?.accountId === scope.accountId && (!scope.login || sameWorkspace(scope.login, current.login)) &&
    getLocalSessionState(current.login, Date.now()) === 'valid')
}

export async function readOverviewInTransaction(tx, scope, excluded = new Set()) {
  const [login, confirmedRows, allQueued, state, derived, operations] = await Promise.all([
    getLocalLoginInTransaction(tx), listConfirmedRowsInTransaction(tx, scope),
    listOperationsInTransaction(tx, scope), getClassStateInTransaction(tx, scope),
    requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId])),
    listReadOperationsInTransaction(tx, scope),
  ])
  if (login?.accountId !== scope.accountId || (scope.login && !sameWorkspace(scope.login, login)) ||
      (state.clearGeneration ?? 0) !== (scope.clearGeneration ?? 0) ||
      getLocalSessionState(login, Date.now()) !== 'valid') return null
  const queue = allQueued.filter(operation => !excluded.has(operation.op_id))
  const projected = projectRows(confirmedRows, withLocalClassCreation(queue, state), projectors)
  const confirmed = withTaskAssignments(confirmedRows, confirmedRows, [], operations, state)
  const rows = withTaskAssignments(projected.rows, confirmedRows, queue, operations, state)
  const knownMissing = Number.isSafeInteger(state.readSyncedSeq) && state.readSyncedSeq >= state.seenSeq
  const effects = derived?.legacy_effects ?? []
  const classroom = confirmed.find(row => row.entity === 'class' && row.key.class_id === scope.classId)
  return {
    confirmed, rows, queue, effects, operations, notCreated: state.notCreated,
    writeReason: classWritePolicy(state, confirmedRows.find(row => row.entity === 'class'), queue).reason,
    classroomName: classroom?.value?.name ?? state.classSummary?.name ?? '',
    overview: buildTaskOverview({ confirmed, rows, effects, knownMissing, queue }),
  }
}

export function readOverview(db, scope) {
  if (!db || !scope) return Promise.resolve(null)
  return runStorageTransaction(db, [...OVERVIEW_STORES, ...historyExtraStores], 'readonly', async tx => {
    const data = await readOverviewInTransaction(tx, scope)
    return data && { ...data, ...await loadHistoryGuards(tx, scope, data) }
  })
}

export function useOverview(db, scope) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState()
  useEffect(() => {
    if (!db || !scope) return undefined
    let current = true
    readOverview(db, scope).then(
      value => { if (current) setData(value) },
      () => { if (current) setData(null) },
    )
    return () => { current = false }
  }, [dataVersion, db, scope])
  return data
}

export function findTask(data, id) {
  return data?.overview.active.find(card => card.id === id) ?? data?.overview.voided.find(card => card.id === id)
}
