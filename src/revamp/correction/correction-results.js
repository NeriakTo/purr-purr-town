import { withScopeLogin } from '../session/login-identity.js'
import { createOperationBatch } from '../ops/index.js'
import { createUndoOperations } from '../ops/undo.js'
import { markCancellationInTransaction } from '../sender/cancellation.js'
import {
  getDraftInTransaction, getLocalLoginInTransaction, requestResult, runStorageTransaction, saveDraftInTransaction, StorageError,
} from '../storage/queue-storage.js'

// 使用既有班級草稿儲存區，班級清除時會一併刪除。草稿選取只留在畫面。
export const CORRECTION_RESULT_STORE = 'checkInDrafts'
const RESULT_KEY = 'correction-results'
const STALE = 'CORRECTION_RESULT_CHANGED'
const stale = () => new StorageError(STALE, '訂正結果已更新')
const options = { randomUUID: () => globalThis.crypto.randomUUID(), now: Date.now }
const resultStores = ['localLogin', 'classState', CORRECTION_RESULT_STORE, 'queuedOps']
const pending = { kind: 'pending' }
const awaitingUndo = row => row.abandonRequested && row.original.kind === 'committed' && row.original.receipt?.result?.noop === false && !row.undo
const unfinished = row => row.original.kind === 'pending' || row.undo?.kind === 'pending' || awaitingUndo(row)

function validResultRow(row) {
  return typeof row?.operation?.op_id === 'string' &&
    typeof row.operation.payload?.correction_id === 'string' &&
    typeof row.original?.kind === 'string'
}

function validResultBatches(draft) {
  if (!Array.isArray(draft)) return []
  return draft.filter(batch => typeof batch?.id === 'string' &&
    Array.isArray(batch.rows) && batch.rows.length > 0 && batch.rows.every(validResultRow))
}

async function getResults(tx, scope) {
  return validResultBatches(await getDraftInTransaction(tx, scope, RESULT_KEY))
}

function saveResults(tx, scope, batches) {
  return saveDraftInTransaction(tx, scope, RESULT_KEY, batches)
}

function saveSettlement(tx, { accountId, classId }, batches) {
  // 先算完整份結果再以單一請求寫入。班級或登入的存取檢查由送出器執行。
  return requestResult(tx.objectStore(CORRECTION_RESULT_STORE).put({
    accountId, classId, draftId: RESULT_KEY, draft: batches,
  }))
}

export function createCorrectionBatch(db, scope, items, title, operationOptions, isCurrent = () => true) {
  return createOperationBatch(db, scope, items, {
    ...options, ...operationOptions, extraStores: [CORRECTION_RESULT_STORE],
    async afterCreateInTransaction(tx, _scope, operations) {
      if (!isCurrent()) throw stale()
      const history = await getResults(tx, scope)
      const [first] = operations
      const batch = {
        id: first.op_id, type: first.type, title,
        rows: operations.map(({ op_id, type, payload }) => ({
          operation: { op_id, type, payload }, original: pending,
        })),
      }
      // 新一批取代畫面中的上一批。等待結案及補撤銷的意圖保留到送出器處理完。
      await saveResults(tx, scope, [batch, ...history.filter(entry => entry.rows.some(unfinished))
        .map(entry => ({ ...entry, hidden: true }))])
    },
  })
}

export function readCorrectionResults(db, scope) {
  return runStorageTransaction(db, ['localLogin', CORRECTION_RESULT_STORE], 'readonly', async tx =>
    (await getLocalLoginInTransaction(tx))?.accountId === scope.accountId ? getResults(tx, scope) : [])
}

export async function hideCorrectionBatch(db, scope, id) {
  await runStorageTransaction(db, resultStores, 'readwrite', async tx => {
    const batches = await getResults(tx, scope)
    await saveResults(tx, scope, batches.map(batch => batch.id === id ? { ...batch, hidden: true } : batch))
  })
}

export async function observeCorrectionSettlement(tx, event) {
  const batches = await getResults(tx, event)
  const evidence = { kind: event.kind, receipt: event.receipt }
  let changed = false
  const next = batches.map(batch => ({
    ...batch, rows: batch.rows.map(row => {
      if (row.operation.op_id === event.op_id && row.original.kind === 'pending') {
        changed = true
        return { ...row, original: evidence }
      }
      if (row.undo?.opId === event.op_id && row.undo.kind === 'pending') {
        changed = true
        return { ...row, undo: { ...row.undo, ...evidence } }
      }
      return row
    }),
  }))
  if (changed) await saveSettlement(tx, event, next)
}

function restorationPlan(batch) {
  if (!batch || batch.restored) return null
  return {
    undo: batch.rows.filter(row => row.original.kind === 'committed' && row.original.receipt?.result?.noop === false),
    cancel: batch.rows.filter(row => row.original.kind === 'pending').map(row => row.operation.op_id),
  }
}

function matchingPlan(current, planned) {
  const ids = plan => [plan.undo.map(row => row.operation.op_id), plan.cancel]
  return current && JSON.stringify(ids(current)) === JSON.stringify(ids(planned))
}

const undoItems = rows => rows.map(({ operation, original }) =>
  ({ originalOperation: operation, originalReceipt: original.receipt }))

function attachUndos(rows, operations) {
  const byTarget = new Map(operations.map(operation => [operation.payload.target_op_id, operation.op_id]))
  return rows.map(row => {
    const opId = byTarget.get(row.operation.op_id)
    return opId ? { ...row, undo: { ...pending, opId } } : row
  })
}

async function restoreWithPlan(db, scope, id, plan, operationOptions, isCurrent) {
  async function apply(tx, operations) {
    const batches = await getResults(tx, scope)
    const current = batches.find(batch => batch.id === id && !batch.hidden)
    if (!isCurrent() || !matchingPlan(restorationPlan(current), plan)) throw stale()
    for (const opId of plan.cancel) {
      if (await markCancellationInTransaction(tx, scope, opId) !== 'updated') throw stale()
    }
    const rows = attachUndos(current.rows, operations).map(row =>
      plan.cancel.includes(row.operation.op_id) ? { ...row, abandonRequested: true } : row)
    if (!isCurrent()) throw stale()
    await saveResults(tx, scope, batches.map(batch => batch === current ? { ...current, rows, restored: true } : batch))
  }

  if (!plan.undo.length) {
    await runStorageTransaction(db, resultStores, 'readwrite', tx => apply(tx, []))
    return 'updated'
  }
  const result = await createUndoOperations(db, scope, undoItems(plan.undo), {
    ...options, ...operationOptions, extraStores: [CORRECTION_RESULT_STORE],
    afterCreateInTransaction: (tx, _scope, operations) => apply(tx, operations),
  })
  if (result.kind === 'created') return 'updated'
  return result.code === STALE ? 'stale' : 'failed'
}

export async function restoreCorrectionBatch(db, scope, id, operationOptions, isCurrent = () => true) {
  // 收據可能恰好在讀計畫後抵達。重新讀一次，把已成立的原操作改走撤銷。
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const batches = await readCorrectionResults(db, scope)
      const plan = restorationPlan(batches.find(batch => batch.id === id && !batch.hidden))
      if (!isCurrent() || !plan || !plan.undo.length && !plan.cancel.length) return 'stale'
      const result = await restoreWithPlan(db, scope, id, plan, operationOptions, isCurrent)
      if (result !== 'stale') return result
    } catch (error) {
      if (error?.code !== STALE) return 'failed'
    }
  }
  return 'stale'
}

export async function queueAutomaticCorrectionUndos(db, accountId, runtime) {
  const { login, records } = await runStorageTransaction(db, ['localLogin', CORRECTION_RESULT_STORE], 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== accountId) return { records: [] }
    const range = IDBKeyRange.bound([accountId], [accountId, []], false, true)
    return { login, records: await requestResult(tx.objectStore(CORRECTION_RESULT_STORE).getAll(range)) }
  })
  let created = false
  for (const { classId, draftId, draft } of records) {
    if (draftId !== RESULT_KEY) continue
    const scope = withScopeLogin({ accountId, classId }, login)
    for (const batch of validResultBatches(draft)) {
      const rows = batch.rows.filter(awaitingUndo)
      if (!rows.length) continue
      const result = await createUndoOperations(db, scope, undoItems(rows), {
        ...options, ...runtime?.operationOptions, extraStores: [CORRECTION_RESULT_STORE],
        async afterCreateInTransaction(tx, _scope, operations) {
          const batches = await getResults(tx, scope)
          const current = batches.find(entry => entry.id === batch.id)
          const available = new Set(current?.rows.filter(awaitingUndo).map(row => row.operation.op_id))
          if (operations.some(operation => !available.has(operation.payload.target_op_id))) throw stale()
          const rows = attachUndos(current.rows, operations)
          await saveResults(tx, scope, batches.map(entry => entry === current ? { ...current, rows } : entry))
        },
      })
      created ||= result.kind === 'created'
    }
  }
  if (created) runtime?.wake?.()
  return created
}
