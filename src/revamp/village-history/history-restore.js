import { appStore } from '../app/app-store.js'
import { createUndoOperations } from '../ops/undo.js'
import { withScopeLogin } from '../session/login-identity.js'
import { getLocalSessionState } from '../session/session.js'
import { CANCEL_ALREADY_SETTLED, markCancellationInTransaction } from '../sender/cancellation.js'
import {
  deleteDraftInTransaction, getClassStateInTransaction, getDraftInTransaction, getLocalLoginInTransaction,
  isCurrentClassInTransaction, listNeedsAttentionInTransaction, listOperationsInTransaction, requestResult,
  runStorageTransaction, saveDraftInTransaction,
} from '../storage/queue-storage.js'
import { activeOverviewClass, findTask, OVERVIEW_STORES, readOverviewInTransaction } from '../task-overview/task-overview-data.js'
import { operationOptions, publishOverviewChange } from '../task-overview/task-overview-write.js'
import { staleHistory } from './history-write.js'

const draftId = 'village-history-restore'
const stores = [...OVERVIEW_STORES, 'checkInDrafts', 'needsAttention']
const stillLoggedIn = (login, accountId) =>
  login?.accountId === accountId && getLocalSessionState(login, Date.now()) === 'valid'

async function removeIntent(tx, scope, id) {
  const intents = await getDraftInTransaction(tx, scope, draftId)
  if (!intents?.some(item => item.op_id === id)) return false
  const remaining = intents.filter(item => item.op_id !== id)
  if (remaining.length) await saveDraftInTransaction(tx, scope, draftId, remaining)
  else await deleteDraftInTransaction(tx, scope, draftId)
  return true
}

export async function restoreHistory(context, operations, outcomes, lookup) {
  const { db, scope } = context
  // 老師已按下復原，同班關窗仍可保存原操作的取消意圖。
  const isActive = () => activeOverviewClass(db, scope)
  const statuses = operations.flatMap((operation, index) => operation.type === 'submission.set_status'
    ? [{ operation, outcome: outcomes[index] }] : [])
  try {
    let abandonOnly = false
    const waiting = statuses.filter(({ outcome }) => outcome.kind === 'pending').map(({ operation }) => operation)
    const abandoned = waiting.length ? await runStorageTransaction(db, stores, 'readwrite', async tx => {
      const data = await readOverviewInTransaction(tx, scope)
      if (!data || !isActive()) throw staleHistory()
      abandonOnly = Boolean(data.writeReason)
      const intents = (await getDraftInTransaction(tx, scope, draftId)) ?? []
      const added = []
      for (const op of waiting) {
        const kind = await markCancellationInTransaction(tx, scope, op.op_id)
        if (!['updated', 'already_cancelling'].includes(kind)) continue
        if (!intents.some(previous => previous.op_id === op.op_id)) intents.push(op)
        added.push(op.op_id)
      }
      if (!isActive()) throw staleHistory()
      if (added.length && !abandonOnly) await saveDraftInTransaction(tx, scope, draftId, intents)
      return added
    }) : []
    if (abandoned.length) publishOverviewChange()
    if (abandonOnly) return { kind: 'empty', abandoned }
    const restore = statuses.filter(({ operation, outcome }) => !abandoned.includes(operation.op_id) &&
      (outcome.kind === 'pending' || (outcome.kind === 'committed' && outcome.receipt?.result?.noop === false)))
    if (!restore.length) return { kind: 'empty', abandoned }
    const original = await Promise.all(restore.map(async ({ operation, outcome }) => ({
      originalOperation: operation,
      originalReceipt: Array.isArray(outcome.receipt?.changes) ? outcome.receipt : await lookup(db, scope, operation.op_id),
    })))
    if (!isActive() || original.some(item => !item.originalReceipt)) return { kind: 'unknown', abandoned }
    const items = original.filter(item => item.originalReceipt.status === 'committed' &&
      item.originalReceipt.result?.noop === false)
    if (!items.length) return { kind: 'empty', abandoned }
    const result = await createUndoOperations(db, scope, items, { ...operationOptions, extraStores: OVERVIEW_STORES,
      async afterCreateInTransaction(tx) {
        const data = await readOverviewInTransaction(tx, scope)
        if (!isActive() || !data || items.some(item => findTask(data, item.originalOperation.payload.task_id)?.voided)) {
          throw staleHistory()
        }
      },
    })
    if (result.kind === 'created') publishOverviewChange()
    return { ...result, abandoned }
  } catch {
    return { kind: 'storage_error' }
  }
}

async function completeIntent(db, scope, operation) {
  const id = operation.op_id
  const evidence = await runStorageTransaction(db, stores, 'readwrite', async tx => {
    if (!stillLoggedIn(await getLocalLoginInTransaction(tx), scope.accountId) ||
        !await isCurrentClassInTransaction(tx, scope)) return null
    if ((await listOperationsInTransaction(tx, scope)).some(op => op.op_id === id)) return null
    const record = (await listNeedsAttentionInTransaction(tx, scope)).find(item => item.operation.op_id === id)
    if (record?.reason === CANCEL_ALREADY_SETTLED && record.receipt?.status === 'committed' &&
        record.receipt.result?.noop === false) return record.receipt
    await removeIntent(tx, scope, id)
    return null
  })
  if (!evidence) return
  const result = await createUndoOperations(db, scope, [{ originalOperation: operation, originalReceipt: evidence }], {
    ...operationOptions, extraStores: ['checkInDrafts'],
    async afterCreateInTransaction(tx) {
      if (!stillLoggedIn(await getLocalLoginInTransaction(tx), scope.accountId) || !await removeIntent(tx, scope, id)) {
        throw staleHistory()
      }
    },
  })
  if (result.kind === 'created') publishOverviewChange()
}

async function completeRestores(db, accountId) {
  const intents = await runStorageTransaction(db, ['localLogin', 'classState', 'checkInDrafts'], 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (!stillLoggedIn(login, accountId)) return []
    const range = IDBKeyRange.bound([accountId], [accountId, []], false, true)
    const drafts = await requestResult(tx.objectStore('checkInDrafts').getAll(range))
    return Promise.all(drafts.filter(record => record.draftId === draftId).map(async ({ classId, draft }) => {
      const { clearGeneration } = await getClassStateInTransaction(tx, { accountId, classId })
      return { scope: withScopeLogin({ accountId, classId, clearGeneration }, login), draft }
    }))
  })
  for (const { scope, draft } of intents) {
    for (const operation of draft) await completeIntent(db, scope, operation)
  }
}

// 跨關窗和切班的取消競態依原班的異常收據確認，並在建立復原的同一交易清除意圖。
let last
let running = false
function scheduleRestores() {
  const { db, login, dataVersion } = appStore.getState()
  if (running || !db || !login?.accountId || !stillLoggedIn(login, login.accountId) ||
      (last?.db === db && last.login === login && last.dataVersion === dataVersion)) return
  last = { db, login, dataVersion }
  running = true
  void completeRestores(db, login.accountId).catch(() => {
    // 保留意圖，下一次本機資料更新再試。
  }).finally(() => {
    running = false
    scheduleRestores()
  })
}

appStore.subscribe(scheduleRestores)
