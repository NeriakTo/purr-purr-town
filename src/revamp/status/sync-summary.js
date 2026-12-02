import { CONNECTION_STORES, readConnectionDetails } from '../attention/connection-storage.js'
import { CANCEL_ALREADY_SETTLED } from '../sender/cancellation.js'
import { RETIRED_STUDENT_PROPOSAL } from '../sender/sender-storage.js'
import { describeAttention, groupAttention } from '../attention/groups.js'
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
// 各分頁從存放層讀同一份資料，無論是否持有送出權都能算出筆數。
// 首筆的狀態與退避時間決定是否卡住、後面有幾筆等候。首筆退避中的回應遺失也算離線。
// 呼叫端可補上其他已知的離線或卡住情況。傳入目標描述函式時，「需要處理」數合併後的則數。

export const EMPTY_SYNC_SUMMARY = Object.freeze({
  offline: false, login: false, pause: false, stuck: 0, wait: 0, issues: 0, q: 0, oldestCreatedAt: null,
})

const SUMMARY_STORES = ['localLogin', 'queuedOps', 'needsAttention']
const WAITING_CODES = new Set(['AUTH_REQUIRED', 'AUTH_EXPIRED', 'CLASS_FORBIDDEN', 'RELAY_FORBIDDEN'])

// 純函式：由已經讀出來的待送、需要處理與登入狀態算摘要。
export function summarizeSync({ operations, needsAttention, sessionState, now, offline = false, stuck = 0, wait = 0 }) {
  const createdTimes = operations.map(operation => operation.createdAt)
  const head = operations.reduce((first, operation) =>
    operation.client_seq < first.client_seq ? operation : first, operations[0])
  const cancelling = head?.status === 'cancelling'
  const queued = head?.status === 'queued'
  const backingOff = (queued || cancelling) && head.nextAttemptAt > now
  const lastCode = cancelling ? head.cancelCode : head?.lastCode
  const headStuck = head?.status === 'paused' || (queued && (backingOff || WAITING_CODES.has(lastCode))) ||
    (cancelling && Boolean(lastCode))
  return {
    offline: offline || (backingOff && lastCode === 'RESPONSE_LOST'),
    login: sessionState === 'expired',
    pause: operations.some(operation => operation.status === 'paused'),
    stuck: Math.max(stuck, Number(headStuck)),
    wait: Math.max(wait, headStuck ? operations.length - 1 : 0),
    issues: needsAttention.length,
    q: operations.length,
    oldestCreatedAt: createdTimes.length ? Math.min(...createdTimes) : null,
    checkedAt: now,
  }
}

// 同一個唯讀交易取得快照，等交易完成才描述目標和分組。
export async function readSyncSummary(db, scope, {
  now, offline = false, stuck = 0, wait = 0, describeTargets, includeConnection = false, transportRoute, senderState,
} = {}) {
  if (!Number.isFinite(now)) throw new TypeError('readSyncSummary 需要 now（毫秒）')
  const stores = includeConnection ? [...SUMMARY_STORES, ...CONNECTION_STORES] : SUMMARY_STORES
  const snapshot = await runStorageTransaction(db, stores, 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (includeConnection && login?.accountId !== scope.accountId) return null
    const [operations, records] = await Promise.all([
      listOperationsInTransaction(tx, scope),
      listNeedsAttentionInTransaction(tx, scope),
    ])
    const connection = includeConnection ? await readConnectionDetails(tx, scope, operations, records) : null
    return { login, operations, records, connection }
  })
  if (!snapshot) return undefined
  const { login, operations, records, connection } = snapshot
  const localAttention = records.filter(record => record.reason !== RETIRED_STUDENT_PROPOSAL &&
    record.operation.type !== 'submission.propose' &&
    (!includeConnection || record.reason !== CANCEL_ALREADY_SETTLED))
  const needsAttention = describeTargets ? groupAttention(await describeAttention(localAttention, describeTargets)) : localAttention
  const summary = summarizeSync({
    operations, needsAttention, sessionState: getLocalSessionState(login, now), now, offline, stuck, wait,
  })
  if (!connection) return summary
  const senderClass = senderState?.accountId === scope.accountId
    ? senderState.classes.find(item => item.classId === scope.classId) : null
  return { ...summary, connection: { ...connection, groups: needsAttention, route: transportRoute, senderClass } }
}
