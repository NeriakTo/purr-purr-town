import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { listNeedsAttention } from '../storage/queue-storage.js'

// 拒收可能在座位表關閉或頁面重載後才到，從目前班級的處理紀錄要求重讀。
export function watchSeatingRejections() {
  let lastScope
  let lastVersion
  let requested = new Set()
  appStore.subscribe(() => {
    const { db, scope, login, dataVersion } = appStore.getState()
    if (scope !== lastScope) {
      lastScope = scope
      lastVersion = undefined
      requested = new Set()
    }
    if (!db || !scope || login?.accountId !== scope.accountId || lastVersion === dataVersion) return
    lastVersion = dataVersion
    void listNeedsAttention(db, scope).then(records => {
      if (appStore.getState().scope !== scope || dataVersion !== lastVersion) return
      const ids = records.filter(record => record.operation.type === 'seating.save' && record.code === 'STALE_STATE')
        .map(record => record.operation.op_id)
        .filter(id => !requested.has(id))
      if (ids.length && getSyncRuntime()?.requestRead(scope)) for (const id of ids) requested.add(id)
    }).catch(() => {})
  })
}
