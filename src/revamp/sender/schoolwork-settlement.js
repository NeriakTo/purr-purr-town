import { HISTORY_STORE, observeCheckinSettlement } from '../checkin-result/result-storage.js'
import { CORRECTION_RESULT_STORE, observeCorrectionSettlement, queueAutomaticCorrectionUndos } from '../correction/correction-results.js'
import { registerSettlementObserver } from './sender-storage.js'

export const schoolworkSettlementObserver = {
  stores: [HISTORY_STORE, CORRECTION_RESULT_STORE],
  async onSettlement(tx, event) {
    await observeCheckinSettlement(tx, event)
    function keepTransaction(event) {
      if (event.target.source?.name === CORRECTION_RESULT_STORE) event.preventDefault()
    }
    // 訂正請求仍要回報錯誤，只取消它讓共用交易自動中止的預設行為。
    tx.addEventListener('error', keepTransaction)
    try {
      await observeCorrectionSettlement(tx, event)
    } catch {
      // 訂正結果最多寫入一次。失敗時保留原有結果，讓待送與點收繼續結案。
    } finally {
      tx.removeEventListener('error', keepTransaction)
    }
  },
}

export function startSchoolworkSettlementTracking(store, getRuntime, queueAutomaticCheckinUndos) {
  registerSettlementObserver(schoolworkSettlementObserver)
  let busy = false
  let changed = false
  let last
  async function refresh() {
    const { db, login, dataVersion } = store.getState()
    const accountId = login?.accountId
    if (!db || !accountId ||
        (last?.db === db && last.accountId === accountId && last.dataVersion === dataVersion)) return
    if (busy) {
      changed = true
      return
    }
    last = { db, accountId, dataVersion }
    busy = true
    try {
      const runtime = getRuntime()
      const results = await Promise.allSettled([
        queueAutomaticCheckinUndos(db, accountId, runtime),
        queueAutomaticCorrectionUndos(db, accountId, runtime),
      ])
      // 仍有本機意圖時，下次資料刷新會再次處理。
      if (results.some(result => result.status === 'fulfilled' && result.value)) store.notifyDataChanged()
    } catch {
      // 同步環境可能正在重建。等資料刷新後再處理。
    } finally {
      busy = false
      if (changed) {
        changed = false
        void refresh()
      }
    }
  }
  store.subscribe(refresh)
  void refresh()
}
