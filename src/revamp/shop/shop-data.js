import { useEffect, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, runStorageTransaction,
} from '../storage/queue-storage.js'

export function activeShop(db, scope) {
  const current = appStore.getState()
  return Boolean(db && scope && current.status === 'ready' && current.db === db &&
    current.scope === scope && current.login?.accountId === scope.accountId && !current.login.requiresLogin)
}

export function readShop(db, scope) {
  return runStorageTransaction(db, ['localLogin', 'classState', 'confirmedRows', 'queuedOps', 'needsAttention'],
    'readonly', async tx => {
      const login = await getLocalLoginInTransaction(tx)
      if (login?.accountId !== scope.accountId) return null
      const [state, confirmed, queue, attention] = await Promise.all([
        getClassStateInTransaction(tx, scope), listConfirmedRowsInTransaction(tx, scope),
        listOperationsInTransaction(tx, scope), listNeedsAttentionInTransaction(tx, scope),
      ])
      return { state, confirmed, queue, attention }
    })
}

export function useShopData(db, scope) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState()
  useEffect(() => {
    let active = true
    readShop(db, scope).then(
      value => { if (active) setData(value) },
      () => { if (active) setData(null) },
    )
    return () => { active = false }
  }, [db, scope, dataVersion])
  return data
}

function subscribeRuntime(notify) {
  return getSyncRuntime()?.subscribe(notify) ?? (() => {})
}

function connected() {
  const runtime = getSyncRuntime()
  return runtime?.getState().status === 'running' && runtime.isConnectionReady()
}

export function useShopConnection() {
  return useSyncExternalStore(subscribeRuntime, connected)
}
