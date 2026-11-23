import { getLocalSessionState } from '../session/session.js'
import {
  getLocalLoginInTransaction, listNeedsAttentionInTransaction, listOperationsInTransaction, runStorageTransaction,
} from '../storage/queue-storage.js'

// 同步摘要：頁首指示、最上方橫幅、之後的「連線與待送」面板都用這一份數字。
//
// 形狀 { offline, login, pause, stuck, wait, issues, q, oldestCreatedAt }，另加 checkedAt：
// - offline、login、pause 是布林；login 表示本機登入紀錄已到期，pause 表示有待送暫停中。
// - stuck 是卡住的筆數，wait 是卡住那一筆後面在等的筆數，issues 是「需要處理」的則數，q 是待送筆數，都是非負整數。
// - oldestCreatedAt 是最早一筆待送的建立時間（毫秒），沒有待送時是 null；checkedAt 是算這份摘要用的時間（毫秒）。
// 數的是目前這個班，不是整個帳號。
//
// 給之後接真資料的包：
// 1. 筆數一律從存放層讀（listOperations、listNeedsAttention），不從送出迴圈的狀態數。
// 2. 送出迴圈的狀態（createSender 的 getState、onStateChange）只有在 hasLock 是 true 時才拿來補細節，
//    例如哪一筆卡住、後面幾筆在等、目前離線。
// 3. hasLock 是 false 的分頁（等送出權的分頁）classes 是空陣列、accountId 是 null，
//    不得因為 classes 是空的就顯示「已同步」；這種分頁的筆數照樣從存放層讀。
// 4. 離線、卡住筆數、後面在等的筆數，已併入的介面還沒有提供；現在由呼叫端注入，預設沒有離線、0、0。
// 5. 「需要處理」現在數筆數；同一位學生同一份作業合併成一則的數法由之後的包定。

export const EMPTY_SYNC_SUMMARY = Object.freeze({
  offline: false, login: false, pause: false, stuck: 0, wait: 0, issues: 0, q: 0, oldestCreatedAt: null,
})

const SUMMARY_STORES = ['localLogin', 'queuedOps', 'needsAttention']

// 純函式：由已經讀出來的待送、需要處理與登入狀態算摘要。
export function summarizeSync({ operations, needsAttention, sessionState, now, offline = false, stuck = 0, wait = 0 }) {
  const createdTimes = operations.map(operation => operation.createdAt)
  return {
    offline,
    login: sessionState === 'expired',
    pause: operations.some(operation => operation.status === 'paused'),
    stuck,
    wait,
    issues: needsAttention.length,
    q: operations.length,
    oldestCreatedAt: createdTimes.length ? Math.min(...createdTimes) : null,
    checkedAt: now,
  }
}

// 在同一個唯讀交易裡讀目前班級的待送、需要處理與本機登入紀錄，算出摘要。
export function readSyncSummary(db, scope, { now, offline = false, stuck = 0, wait = 0 } = {}) {
  if (!Number.isFinite(now)) throw new TypeError('readSyncSummary 需要 now（毫秒）')
  return runStorageTransaction(db, SUMMARY_STORES, 'readonly', async tx => {
    const [operations, needsAttention, login] = await Promise.all([
      listOperationsInTransaction(tx, scope),
      listNeedsAttentionInTransaction(tx, scope),
      getLocalLoginInTransaction(tx),
    ])
    return summarizeSync({
      operations, needsAttention, sessionState: getLocalSessionState(login, now), now, offline, stuck, wait,
    })
  })
}
