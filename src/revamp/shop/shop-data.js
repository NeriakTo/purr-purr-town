import { classWritePolicy } from '../data/class-write-policy.js'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { createPurchase } from '../ops/index.js'
import { writePassport } from '../passport/passport-data.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, requestResult, runStorageTransaction,
} from '../storage/queue-storage.js'
import { buildShop, purchaseBlock } from './shop-model.js'

export function activeShop(db, scope) {
  const current = appStore.getState()
  return Boolean(db && scope && current.status === 'ready' && current.db === db &&
    current.scope === scope && current.login?.accountId === scope.accountId && !current.login.requiresLogin)
}

export function readShop(db, scope, opId) {
  const stores = ['localLogin', 'classState', 'confirmedRows', 'queuedOps', 'needsAttention']
  if (opId) stores.push('readOperations')
  return runStorageTransaction(db, stores,
    'readonly', async tx => {
      const login = await getLocalLoginInTransaction(tx)
      if (login?.accountId !== scope.accountId) return null
      const [state, confirmed, queue, attention, readOperation] = await Promise.all([
        getClassStateInTransaction(tx, scope), listConfirmedRowsInTransaction(tx, scope),
        listOperationsInTransaction(tx, scope), listNeedsAttentionInTransaction(tx, scope),
        opId && requestResult(tx.objectStore('readOperations').get([scope.accountId, scope.classId, opId])),
      ])
      return { state, confirmed, queue, attention, readOperation,
        writeReason: classWritePolicy(state, confirmed.find(row => row.entity === 'class'), queue).reason }
    })
}

export function useShopData(db, scope, opId) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState()
  useEffect(() => {
    let active = true
    readShop(db, scope, opId).then(
      value => { if (active) setData(value) },
      () => { if (active) setData(null) },
    )
    return () => { active = false }
  }, [db, scope, dataVersion, opId])
  return data
}

function subscribeRuntime(notify) {
  const runtime = getSyncRuntime()
  const stopRuntime = runtime?.subscribe(notify)
  const stopRead = runtime?.subscribeReadState(notify)
  return () => { stopRuntime?.(); stopRead?.() }
}

export function useShopConnection(scope) {
  return useSyncExternalStore(subscribeRuntime, () => {
    const runtime = getSyncRuntime()
    return runtime?.getState().status === 'running' && runtime.isConnectionReady() &&
      runtime.getReadState(scope)?.result?.kind === 'success'
  })
}

function subscribeNetwork(notify) {
  window.addEventListener('online', notify)
  window.addEventListener('offline', notify)
  return () => {
    window.removeEventListener('online', notify)
    window.removeEventListener('offline', notify)
  }
}

const deviceOffline = () => navigator.onLine === false
export function useShopOffline() {
  return useSyncExternalStore(subscribeNetwork, deviceOffline)
}

export async function submitPurchase(db, scope, { studentId, productId, points }) {
  if (!activeShop(db, scope)) return { kind: 'changed' }
  const runtime = getSyncRuntime()
  if (runtime?.getState().status !== 'running') return { kind: 'connection_required' }

  return writePassport({
    db, scope, studentId, requiresConnection: true,
    plan({ confirmed }) {
      if (!activeShop(db, scope)) return { kind: 'changed' }
      const { students, products } = buildShop(confirmed)
      const student = students.find(row => row.id === studentId)
      const product = products.find(row => row.id === productId)
      if (!student || !product) return { kind: 'changed' }
      if (product.ready && product.points !== points) return { kind: 'price_changed' }
      const kind = purchaseBlock(student, product)
      if (kind) return { kind }
      return { kind: 'ready', items: [{ type: 'shop.purchase', input: {
        student_id: studentId, product_id: productId, expect_price_points: points,
      } }] }
    },
    single(database, currentScope, input, options) {
      return createPurchase(database, currentScope, input, {
        ...options,
        isConnectionReady: () => activeShop(db, scope) && runtime.getState().status === 'running' &&
          options.isConnectionReady(),
      })
    },
  })
}
