import { appStore } from '../app/app-store.js'
import { lookupPassportCorrectionReceipt } from '../passport/passport-data.js'
import {
  getDraft, getDraftInTransaction, runStorageTransaction, saveDraftInTransaction, StorageError,
} from '../storage/queue-storage.js'
import { activeOverviewClass, findTask, OVERVIEW_STORES, readOverview, readOverviewInTransaction } from './task-overview-data.js'
import { enqueueOverview, requireVersion, TASK_RESTORE_DRAFT } from './task-overview-write.js'

const stores = [...OVERVIEW_STORES, 'checkInDrafts']
const matchingTask = (data, taskId) =>
  data.confirmed.find(row => row.entity === 'task' && row.key.task_id === taskId)

async function forget(tx, scope, opId, taskId) {
  const draft = await getDraftInTransaction(tx, scope, TASK_RESTORE_DRAFT)
  if (draft?.[opId] !== taskId) return false
  delete draft[opId]
  await saveDraftInTransaction(tx, scope, TASK_RESTORE_DRAFT, draft)
  return true
}

async function finishRestores(context) {
  const { db, scope, isActive } = context
  const draft = await getDraft(db, scope, TASK_RESTORE_DRAFT)
  const entries = Object.entries(draft ?? {})
  if (!entries.length || !isActive()) return
  const data = await readOverview(db, scope)
  if (!data || data.notCreated || !isActive()) return
  const queued = new Set(data.queue.map(op => op.op_id))
  for (const [opId, taskId] of entries) {
    if (queued.has(opId) || !isActive()) continue
    const confirmed = matchingTask(data, taskId)
    if (confirmed?.incomplete) continue
    let receiptRev
    if (confirmed?.value?.voided === true && !confirmed.last_op_id) {
      const receipt = await lookupPassportCorrectionReceipt(db, scope, opId)
      if (!receipt || !isActive()) continue
      if (receipt.status === 'committed' && receipt.result?.noop === false) {
        const change = receipt.changes?.find(row => row.entity === 'task' && row.key.task_id === taskId &&
          row.value?.voided === true && row.prev_rev < row.rev)
        receiptRev = change?.rev
      }
    }
    function isOriginalVoid(row) {
      if (row?.value?.voided !== true) return false
      return row.last_op_id ? row.last_op_id === opId : row.rev === receiptRev
    }
    if (!isOriginalVoid(confirmed)) {
      // 放棄成功、作廢遭拒或作業已被別的操作改過。
      await runStorageTransaction(db, stores, 'readwrite', async tx => {
        const fresh = await readOverviewInTransaction(tx, scope)
        if (!fresh || !isActive() || fresh.notCreated || fresh.queue.some(op => op.op_id === opId)) return
        const current = matchingTask(fresh, taskId)
        if (!current?.incomplete && !isOriginalVoid(current)) {
          await forget(tx, scope, opId, taskId)
        }
      })
      continue
    }
    const card = findTask(data, taskId)
    if (!card?.version || card.version.after_op || !card.voided) continue
    await enqueueOverview(context, [{ type: 'task.restore', input: { task_id: taskId } }], async (fresh, [operation], tx) => {
      const target = findTask(fresh, taskId)
      requireVersion(target, card, operation, true)
      if (!isOriginalVoid(matchingTask(fresh, taskId)) || !await forget(tx, scope, opId, taskId) || !isActive()) {
        throw new StorageError('OVERVIEW_STALE', '資料已變更')
      }
    }, ['checkInDrafts'])
  }
}

// 使用同班既有草稿儲存與同步通知，關窗或重載後仍可處理先成立的作廢。
let last
let running = false
function scheduleRestores() {
  const { db, scope, login, dataVersion } = appStore.getState()
  if (running || !activeOverviewClass(db, scope) ||
      (last?.db === db && last.scope === scope && last.dataVersion === dataVersion && last.token === login.token)) return
  last = { db, scope, dataVersion, token: login.token }
  running = true
  const context = { db, scope, isActive: () => activeOverviewClass(db, scope) }
  void finishRestores(context).catch(() => {
    // 保留原意圖，下一次同班同步通知會再檢查。
  }).finally(() => {
    running = false
    scheduleRestores()
  })
}

appStore.subscribe(scheduleRestores)
