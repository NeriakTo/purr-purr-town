import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { activeCorrectionAssignment, CORRECTION_ENTITY, REDO_CORRECTION, SET_CORRECTION_DUE } from '../ops/correction.definitions.js'
import { createOperationBatch } from '../ops/index.js'
import { createUndoOperations } from '../ops/undo.js'
import { CANCEL_ALREADY_SETTLED, markCancellationInTransaction } from '../sender/cancellation.js'
import { readClassWritePolicy, readClassWritePolicyInTransaction } from '../storage/queue-storage.js'
import { withScopeLogin } from '../session/login-identity.js'
import {
  getClassStateInTransaction, getDraftInTransaction, getLocalLoginInTransaction, removeOperationInTransaction,
  requestResult, runStorageTransaction,
  StorageError, writeClassDataInTransaction,
} from '../storage/queue-storage.js'

// 使用既有班級草稿儲存區，班級清除時會一併刪除。草稿選取只留在畫面。
export const CORRECTION_RESULT_STORE = 'checkInDrafts'
const RESULT_KEY = 'correction-results'
const STALE = 'CORRECTION_RESULT_CHANGED'
const STALE_ROUND = 'CORRECTION_ROUND_CHANGED'
const stale = () => new StorageError(STALE, '訂正結果已更新')
const options = { randomUUID: () => globalThis.crypto.randomUUID(), now: Date.now }
const resultStores = ['localLogin', 'classState', CORRECTION_RESULT_STORE, 'queuedOps']
const pending = { kind: 'pending' }
const awaitingUndo = row => row.abandonRequested && !row.abandonOnly && row.original.kind === 'committed' && row.original.receipt?.result?.noop === false && !row.undo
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
  return writeClassDataInTransaction(tx, scope, () => saveSettlement(tx, scope, batches))
}

function saveSettlement(tx, { accountId, classId }, batches) {
  // 先算完整份結果再以單一請求寫入。班級或登入的存取檢查由送出器執行。
  return requestResult(tx.objectStore(CORRECTION_RESULT_STORE).put({
    accountId, classId, draftId: RESULT_KEY, draft: batches,
  }))
}

async function verifySeenRounds(tx, scope, items) {
  const seen = items.filter(item => item.input.seen)
  if (!seen.length) return
  const rounds = await listConfirmedRowsByEntityInTransaction(tx, scope, CORRECTION_ENTITY)
  for (const { input } of seen) {
    const row = rounds.find(entry => entry.key.correction_id === input.correction_id)
    if (!row?.value || row.incomplete || row.rev !== input.seen.rev || row.basis_rev !== input.seen.basisRev ||
        row.value.status !== input.seen.status || !(await activeCorrectionAssignment(tx, scope, row.value))) {
      throw new StorageError(STALE_ROUND, '訂正狀態已更新。')
    }
  }
}

export async function createCorrectionBatch(db, scope, items, title, operationOptions, isCurrent = () => true) {
  const created = await createOperationBatch(db, scope, items, {
    ...options, ...operationOptions, extraStores: [CORRECTION_RESULT_STORE],
    async afterCreateInTransaction(tx, _scope, operations) {
      if (!isCurrent()) throw stale()
      await verifySeenRounds(tx, scope, items)
      const history = await getResults(tx, scope)
      const [first] = operations
      const batch = {
        id: first.op_id, type: first.type, title,
        rows: operations.map(operation => ({ operation, original: pending })),
      }
      // 退回保留原收據和撤銷證據，供已結束列在重載後使用。
      if (!isCurrent()) throw stale()
      await saveResults(tx, scope, [batch, ...history.filter(entry => entry.type === REDO_CORRECTION ||
        entry.rows.some(unfinished))
        .map(entry => ({ ...entry, hidden: true }))])
    },
  })
  return [STALE, STALE_ROUND].includes(created.code) ? { kind: 'stale' } : created
}

export function readCorrectionResults(db, scope) {
  return runStorageTransaction(db, ['localLogin', CORRECTION_RESULT_STORE], 'readonly', async tx =>
    (await getLocalLoginInTransaction(tx))?.accountId === scope.accountId ? getResults(tx, scope) : [])
}

export function readCorrectionOperationHistory(db, scope) {
  return runStorageTransaction(db, ['localLogin', 'readOperations'], 'readonly', async tx => {
    if ((await getLocalLoginInTransaction(tx))?.accountId !== scope.accountId) return []
    const prefix = [scope.accountId, scope.classId]
    return requestResult(tx.objectStore('readOperations').index('byClassSequence')
      .getAll(IDBKeyRange.bound(prefix, [...prefix, []], false, true)))
  })
}

export function redoReceiptMatches(receipt, operation) {
  if (operation?.type !== REDO_CORRECTION || receipt?.op_id !== operation.op_id ||
      receipt.status !== 'committed' || receipt.result?.noop !== false ||
      receipt.changes?.length !== 2) return false
  const [original, next] = receipt.changes
  return original.entity === 'correction' && original.key?.correction_id === operation.payload.correction_id &&
    ['confirmed', 'returned'].includes(original.prev_value?.status) && original.value?.status === 'redo' &&
    next.entity === 'correction' && next.key?.correction_id === operation.payload.next_correction_id &&
    next.prev_rev === 0 && next.value?.status === 'required'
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
  const key = id => [event.accountId, event.classId, id]
  let redoConflict
  let changed = false
  const next = batches.map(batch => {
    const abandonedRedo = batch.type === REDO_CORRECTION && event.reason === CANCEL_ALREADY_SETTLED &&
      batch.id === event.op_id && event.kind === 'committed'
    return { ...batch, restored: batch.restored || abandonedRedo, rows: batch.rows.map(row => {
      if (row.operation.op_id === event.op_id && row.original.kind === 'pending') {
        changed = true
        return { ...row, original: evidence, abandonRequested: row.abandonRequested || abandonedRedo }
      }
      if (row.undo?.opId === event.op_id && row.undo.kind === 'pending') {
        changed = true
        if (batch.type === REDO_CORRECTION && event.receipt?.code === 'UNDO_CONFLICT') redoConflict = row.operation
        return { ...row, undo: { ...row.undo, ...evidence } }
      }
      return row
    }) }
  })
  if (redoConflict && event.inAttention) {
    const store = tx.objectStore('needsAttention')
    const record = await requestResult(store.get(key(event.op_id)))
    if (record) await requestResult(store.put({ ...record, correctionOriginal: redoConflict }))
  }
  if (changed) await saveSettlement(tx, event, next)
}

function restorationPlan(batch) {
  if (!batch || batch.type === SET_CORRECTION_DUE ||
      batch.restored && !(batch.type === REDO_CORRECTION && batch.rows[0].undo?.kind === 'rejected')) return null
  return {
    undo: batch.rows.filter(row => row.original.kind === 'committed' && row.original.receipt?.result?.noop === false &&
      (batch.type !== REDO_CORRECTION || redoReceiptMatches(row.original.receipt, row.operation))),
    cancel: batch.rows.filter(row => row.original.kind === 'pending').map(row => row.operation.op_id),
  }
}

export async function restoreRemoteRedo(db, scope, item, title, operationOptions, isCurrent) {
  if (!redoReceiptMatches(item.original.receipt, item.operation)) return 'failed'
  const result = await createUndoOperations(db, scope, undoItems([item]), {
    ...options, ...operationOptions, extraStores: [CORRECTION_RESULT_STORE],
    async afterCreateInTransaction(tx, _scope, operations) {
      if (!isCurrent()) throw stale()
      const history = await getResults(tx, scope)
      if (history.some(batch => batch.id === item.operation.op_id)) throw stale()
      await saveResults(tx, scope, [{
        id: item.operation.op_id, type: REDO_CORRECTION, title, restored: true,
        rows: attachUndos([item], operations),
      }, ...history.map(batch => ({ ...batch, hidden: true }))])
    },
  })
  return result.kind === 'created' ? 'updated' : 'failed'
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
    const current = batches.find(batch => batch.id === id && (!batch.hidden || batch.type === REDO_CORRECTION))
    const policy = await readClassWritePolicyInTransaction(tx, scope)
    const actual = restorationPlan(current)
    if (policy.code && actual) actual.undo = []
    if (!isCurrent() || !matchingPlan(actual, plan)) throw stale()
    for (const opId of plan.cancel) {
      if (await markCancellationInTransaction(tx, scope, opId) !== 'updated') throw stale()
    }
    const rows = attachUndos(current.rows, operations).map(row =>
      plan.cancel.includes(row.operation.op_id) ? { ...row, abandonRequested: true, ...(policy.code && { abandonOnly: true }) } : row)
    if (!isCurrent()) throw stale()
    await saveResults(tx, scope, [{ ...current, hidden: false, rows, restored: true },
      ...batches.filter(batch => batch !== current).map(batch => ({ ...batch, hidden: true }))])
  }

  if (!plan.undo.length) {
    await runStorageTransaction(db, [...resultStores, 'confirmedRows'], 'readwrite', tx => apply(tx, []))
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
      const policy = await readClassWritePolicy(db, scope)
      const plan = restorationPlan(batches.find(batch => batch.id === id && (!batch.hidden || batch.type === REDO_CORRECTION)))
      if (policy.code && plan) plan.undo = []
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
  const { login, records } = await runStorageTransaction(db, ['localLogin', 'classState', CORRECTION_RESULT_STORE], 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== accountId) return { records: [] }
    const range = IDBKeyRange.bound([accountId], [accountId, []], false, true)
    const drafts = await requestResult(tx.objectStore(CORRECTION_RESULT_STORE).getAll(range))
    const records = await Promise.all(drafts.filter(record => record.draftId === RESULT_KEY).map(async ({ classId, draft }) => {
      const { clearGeneration } = await getClassStateInTransaction(tx, { accountId, classId })
      return { classId, draft, clearGeneration }
    }))
    return { login, records }
  })
  let created = false
  for (const { classId, draft, clearGeneration } of records) {
    const scope = withScopeLogin({ accountId, classId, clearGeneration }, login)
    for (const batch of validResultBatches(draft)) {
      const rows = batch.rows.filter(awaitingUndo)
      if (!rows.length) continue
      const result = await createUndoOperations(db, scope, undoItems(rows), {
        ...options, ...runtime?.operationOptions, extraStores: [CORRECTION_RESULT_STORE, 'needsAttention'],
        async afterCreateInTransaction(tx, _scope, operations) {
          const batches = await getResults(tx, scope)
          const current = batches.find(entry => entry.id === batch.id)
          const available = new Set(current?.rows.filter(awaitingUndo).map(row => row.operation.op_id))
          if (operations.some(operation => !available.has(operation.payload.target_op_id))) throw stale()
          const attached = operations.slice()
          let sourceRows = current.rows
          if (current.type === REDO_CORRECTION) {
            for (const operation of operations) {
              const target = operation.payload.target_op_id
              const store = tx.objectStore('needsAttention')
              const evidence = await requestResult(store.get([accountId, classId, target]))
              if (evidence?.reason !== CANCEL_ALREADY_SETTLED) continue
              if (evidence.undoOpId) {
                await removeOperationInTransaction(tx, scope, operation.op_id)
                attached.splice(attached.indexOf(operation), 1)
                sourceRows = sourceRows.map(row => row.operation.op_id === target ? { ...row, undo: {
                  kind: evidence.undoReceipt?.status ?? 'pending', opId: evidence.undoOpId, receipt: evidence.undoReceipt,
                } } : row)
              } else await requestResult(store.put({ ...evidence, undoOpId: operation.op_id }))
            }
          }
          const rows = attachUndos(sourceRows, attached)
          await saveResults(tx, scope, batches.map(entry => entry === current ? { ...current, rows } : entry))
        },
      })
      created ||= result.kind === 'created'
    }
  }
  if (created) runtime?.wake?.()
  return created
}
