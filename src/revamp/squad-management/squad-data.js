import { useCallback, useEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { createOperationBatch, projectors } from '../ops/index.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, runStorageTransaction, StorageError,
} from '../storage/queue-storage.js'
import { rebaseSquadDraft, squadSnapshot } from './squad-model.js'

const isGroupOperation = ({ type }) => type === 'group.assign_students' || type === 'group.save'

async function readRoster(tx, scope, state) {
  const [confirmed, operations] = await Promise.all([
    listConfirmedRowsInTransaction(tx, scope), listOperationsInTransaction(tx, scope),
  ])
  const queue = state ? withLocalClassCreation(operations, state) : operations
  return { operations, snapshot: squadSnapshot(projectRows(confirmed, queue, projectors).rows) }
}

function readSquadData(db, scope) {
  return runStorageTransaction(db, ['localLogin', 'confirmedRows', 'queuedOps', 'classState', 'needsAttention'], 'readonly', async tx => {
    if ((await getLocalLoginInTransaction(tx))?.accountId !== scope.accountId) return undefined
    const state = await getClassStateInTransaction(tx, scope)
    const [{ operations, snapshot }, attention] = await Promise.all([
      readRoster(tx, scope, state), listNeedsAttentionInTransaction(tx, scope),
    ])
    const rejected = attention.filter(record => isGroupOperation(record.operation))
    return {
      snapshot, notCreated: state.notCreated, pending: operations.some(isGroupOperation),
      rejectedIds: new Set(rejected.map(record => record.operation.op_id)),
      staleIds: rejected.filter(record => record.code === 'STALE_STATE').map(record => record.operation.op_id),
    }
  })
}

async function enqueue(db, scope, items, isActive) {
  return createOperationBatch(db, scope, items, {
    randomUUID: () => globalThis.crypto.randomUUID(),
    now: Date.now,
    async afterCreateInTransaction(tx) {
      const leaderChanges = items.filter(({ type, input }) => type === 'group.save' && input.leader_student_id)
      if (leaderChanges.length) {
        const { snapshot } = await readRoster(tx, scope)
        const invalid = leaderChanges.some(({ input }) =>
          snapshot.students.get(input.leader_student_id)?.group !== input.group_key)
        if (invalid) throw new StorageError('SQUAD_STALE_LEADER', '村民已不在這個小隊')
      }
      if (!isActive()) throw new StorageError('SQUAD_INACTIVE', '原小隊視窗已關閉')
    },
  })
}

export function useSquadData({ db, scope, isActive }) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState()
  const [readFailed, setReadFailed] = useState(false)
  const [submittedIds, setSubmittedIds] = useState([])
  const generation = useRef(0)
  const requestedReads = useRef(new Set())
  const refresh = useCallback(async () => {
    const request = ++generation.current
    try {
      const next = await readSquadData(db, scope)
      if (request === generation.current && isActive()) {
        setData(next)
        setReadFailed(false)
      }
      return next
    } catch {
      if (request === generation.current && isActive()) setReadFailed(true)
      return undefined
    }
  }, [db, scope, isActive])

  useEffect(() => {
    void Promise.resolve().then(refresh)
  }, [dataVersion, refresh])

  useEffect(() => {
    const newStale = data?.staleIds.filter(id => !requestedReads.current.has(id)) ?? []
    if (newStale.length && getSyncRuntime()?.requestRead(scope)) {
      for (const id of newStale) requestedReads.current.add(id)
    }
  }, [data, scope])

  const save = useCallback(async (items, draft) => {
    if (!isActive()) return { kind: 'inactive' }
    const result = await enqueue(db, scope, items, isActive)
    if (result.kind === 'created') {
      if (isActive()) setSubmittedIds(result.operations.map(operation => operation.op_id))
      await refresh()
      appStore.notifyDataChanged()
      getSyncRuntime()?.wake()
      return isActive() ? result : { kind: 'inactive' }
    }
    if (!isActive()) return { kind: 'inactive' }
    if (result.kind === 'stale_state' || result.code === 'SQUAD_STALE_LEADER') {
      const latest = await refresh()
      if (!isActive()) return { kind: 'inactive' }
      if (latest) return { kind: 'stale_state', draft: rebaseSquadDraft(draft, latest.snapshot) }
      return { kind: 'storage_error' }
    }
    if (result.code === 'CLASS_NOT_CREATED') void refresh()
    return result
  }, [db, scope, isActive, refresh])

  return {
    save, readFailed,
    snapshot: data?.snapshot,
    notCreated: data?.notCreated,
    pending: data?.pending,
    rejectionKey: submittedIds.filter(id => data?.rejectedIds.has(id)).join(','),
  }
}
