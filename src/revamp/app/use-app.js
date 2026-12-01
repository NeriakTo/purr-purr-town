import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { appStore } from './app-store.js'
import { readCurrentSyncSummary } from './current-sync-summary.js'
import { dataAccess, NO_PROJECTORS } from './data-access.js'
import { dialogStack } from './dialog-stack.js'
import { markScopedReadError } from './scoped-read-error.js'

// React 端讀入口狀態、視窗堆疊與資料。狀態變了才重畫，不另外包一層。

export function useAppState() {
  return useSyncExternalStore(appStore.subscribe, appStore.getState)
}

export function useCurrentPage() {
  return useAppState().page
}

export function useDialogStack() {
  return useSyncExternalStore(dialogStack.subscribe, dialogStack.getStack)
}

const EMPTY_READ = Object.freeze({ key: null, value: undefined, error: null })
const SUMMARY_REFRESH_MS = 60_000

function scopeKeyOf({ db, scope }, extra) {
  return db && scope ? JSON.stringify([scope.accountId, scope.classId, extra]) : null
}

// 同一個班、同一種讀法重讀時保留上一次的結果，畫面不閃；換班時先回 undefined。
// 讀取失敗時在畫面元件裡丟出錯誤，由最近的 ReadErrorBoundary 顯示一句話。
function useScopedRead(scopeKey, refreshKey, read) {
  const [result, setResult] = useState(EMPTY_READ)
  useEffect(() => {
    if (scopeKey === null) return undefined
    let active = true
    read().then(
      value => { if (active) setResult({ key: scopeKey, value, error: null }) },
      error => { if (active) setResult({ key: scopeKey, value: undefined, error: markScopedReadError(error) }) },
    )
    return () => { active = false }
  }, [scopeKey, refreshKey, read])
  if (scopeKey === null || result.key !== scopeKey) return undefined
  if (result.error) throw result.error
  return result.value
}

// 整班預估結果：載入中回 undefined，之後回 { rows, unprojectedOperations }。
// projectors 請用模組層的常數，每次重畫傳新物件會一直重讀。
export function useProjectedRows(projectors = NO_PROJECTORS) {
  const state = useAppState()
  const read = useCallback(() => dataAccess.readProjected(projectors), [projectors])
  return useScopedRead(scopeKeyOf(state, ['projected']), state.dataVersion, read)
}

// 同班的一種實體：載入中回 undefined，之後回 ConfirmedRow[]。
export function useConfirmedRows(entity) {
  const state = useAppState()
  const read = useCallback(() => dataAccess.readEntity(entity), [entity])
  return useScopedRead(scopeKeyOf(state, ['entity', entity]), state.dataVersion, read)
}

// 目前班級的同步摘要：資料變更、注入值改變時重算，另外每分鐘重算一次（登入到期與 7 天的判斷跟著時間走）。
export function useSyncSummary() {
  const state = useAppState()
  const { db, scope, syncInputs, dataVersion, login } = state
  const currentScope = login?.accountId === scope?.accountId ? scope : null
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!db || !currentScope) return undefined
    let active = true
    let latest = 0
    function read() {
      const request = ++latest
      readCurrentSyncSummary(db, currentScope, { now: Date.now(), ...syncInputs, includeConnection: true }).then(
        value => { if (active && request === latest) setResult({ db, scope: currentScope, value }) },
        () => { if (active && request === latest) setResult({ db, scope: currentScope, value: null }) },
      )
    }
    read()
    const timer = setInterval(read, SUMMARY_REFRESH_MS)
    return () => { active = false; clearInterval(timer) }
  }, [db, currentScope, syncInputs, dataVersion])
  if (!currentScope || result?.db !== db || result?.scope !== currentScope) return undefined
  return result.value
}
