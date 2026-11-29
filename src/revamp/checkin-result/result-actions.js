import { createUndoOperations } from '../ops/undo.js'
import { markCancellationInTransaction } from '../sender/cancellation.js'
import { registerSettlementObserver } from '../sender/sender-storage.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, requestResult, runStorageTransaction, StorageError,
} from '../storage/queue-storage.js'
import { buildCheckinResult, planResultConfirmation } from './result-model.js'
import {
  getHistory, historyRounds, HISTORY_STORE, observeCheckinSettlement, putHistory, readCheckinHistory,
  readCheckinHistoryInTransaction, RESULT_STORES,
} from './result-storage.js'

const options = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }
const STALE = 'CHECKIN_RESULT_CHANGED'
const stale = () => new StorageError(STALE, '點收結果已更新')

function itemsFor(rows) {
  return rows.map(row => ({
    originalOperation: { op_id: row.opId, type: 'submission.set_status',
      payload: { task_id: row.taskId, student_id: row.studentId, status: row.mark } },
    originalReceipt: row.original.receipt,
  }))
}

function samePlan(first, second) {
  return ['restore', 'abandon', 'uncommitted'].every(group =>
    first[group].length === second[group].length && first[group].every(opId => second[group].includes(opId)))
}

function queuedUndo(row, operation, automatic = false) {
  return {
    ...row, undo: {
      opId: operation.op_id, phase: 'queued', automatic, estimatedDeduction: row.original.deduction,
    },
  }
}

export async function confirmCheckinResult(db, scope, { roundId, plan, retryId, isCurrent = () => true }, runtime) {
  try {
    const snapshot = await readCheckinHistory(db, scope, { roundId })
    if (!isCurrent() || snapshot?.round.roundId !== roundId || !samePlan(plan, planResultConfirmation(
      buildCheckinResult(snapshot.round, snapshot), retryId))) return 'stale'
    if (!plan.restore.length && !plan.abandon.length) return 'stale'
    const { taskId } = snapshot.round
    const items = plan.restore.map(id => ({ ...snapshot.round.rows.find(row => row.opId === id), taskId }))
    async function apply(tx, operations) {
      const current = await readCheckinHistoryInTransaction(tx, scope, { roundId })
      if (!isCurrent() || current?.round.roundId !== roundId ||
          !samePlan(plan, planResultConfirmation(buildCheckinResult(current.round, current), retryId))) throw stale()
      const undos = new Map(operations.map(operation => [operation.payload.target_op_id, operation]))
      for (const opId of plan.abandon) {
        if (await markCancellationInTransaction(tx, scope, opId) !== 'updated') throw stale()
      }
      // 把儲存中的證據留在原輪，佇列即時狀態由讀取時補上。
      const history = await getHistory(tx, scope)
      const round = history.find(item => item.roundId === roundId)
      if (!round) throw stale()
      const rows = round.rows.map(row => {
        const undo = undos.get(row.opId)
        if (undo) return queuedUndo(current.round.rows.find(item => item.opId === row.opId), undo)
        if (plan.abandon.includes(row.opId)) return { ...row, abandonRequested: true }
        return row
      })
      if (!isCurrent()) throw stale()
      await putHistory(tx, history.map(item => item === round ? { ...round, rows, restored: true } : item))
    }
    if (items.length) {
      const result = await createUndoOperations(db, scope, itemsFor(items), {
        ...(runtime?.operationOptions ?? options),
        extraStores: RESULT_STORES,
        afterCreateInTransaction: (tx, _scope, operations) => apply(tx, operations),
      })
      if (result.kind !== 'created') {
        if (result.code === STALE || ['undo_pending', 'undo_target_pending'].includes(result.kind)) return 'stale'
        return 'failed'
      }
    } else {
      await runStorageTransaction(db, RESULT_STORES, 'readwrite', tx => apply(tx, []))
    }
  } catch (error) {
    return error?.code === STALE ? 'stale' : 'failed'
  }
  runtime?.wake()
  return 'updated'
}

export async function confirmRemoteCheckinResult(scope, source, { roundId, taskId, plan, isCurrent }, runtime) {
  const { db, token, getSnapshot } = source
  function eligible() {
    const current = getSnapshot()
    if (!isCurrent() || current?.round.roundId !== roundId || current.round.taskId !== taskId) return null
    const rows = plan.restore.map(id => current.round.rows.find(row => row.opId === id))
    return rows.length && !plan.abandon.length && rows.every(row =>
      row?.undoCode === 'OK' && !row.undo && row.original?.receipt?.status === 'committed') ? rows : null
  }
  const rows = eligible()
  if (!rows) return 'stale'
  const result = await createUndoOperations(db, scope, itemsFor(rows.map(row => ({ ...row, taskId }))), {
    ...(runtime?.operationOptions ?? options),
    extraStores: [HISTORY_STORE],
    async afterCreateInTransaction(tx, _scope, operations) {
      const login = await getLocalLoginInTransaction(tx)
      if (login?.accountId !== scope.accountId || login.token !== token || login.requiresLogin ||
          (await getHistory(tx, scope)).some(round => round.roundId === roundId)) throw stale()

      // 這批剛寫入的復原屬於同一筆交易，重疊只查交易前已有的操作。
      const batchIds = new Set(operations.map(op => op.op_id))
      const index = tx.objectStore('queuedTargets').index('byOperation')
      const targets = await Promise.all(operations.map(op => requestResult(index.getAll(op.op_id))))
      const byTarget = tx.objectStore('queuedTargets').index('byTarget')
      const related = await Promise.all(targets.flat().map(({ entity, entityKey }) =>
        requestResult(byTarget.getAll([scope.accountId, scope.classId, entity, entityKey]))))
      if (related.flat().some(op => !batchIds.has(op.op_id)) || !eligible()) throw stale()
    },
  })
  if (result.kind !== 'created') {
    return result.code === STALE || ['undo_pending', 'undo_target_pending'].includes(result.kind) ? 'stale' : 'failed'
  }
  runtime?.wake()
  return 'updated'
}

const awaitingCreation = row => row.abandonRequested && row.original?.phase === 'committed' && !row.undo

export async function queueAutomaticCheckinUndos(db, accountId, runtime) {
  const rounds = await runStorageTransaction(db, ['localLogin', HISTORY_STORE], 'readonly', async tx => {
    if ((await getLocalLoginInTransaction(tx))?.accountId !== accountId) return []
    const store = tx.objectStore(HISTORY_STORE)
    const records = await requestResult(store.getAll(IDBKeyRange.bound([accountId], [accountId, []], false, true)))
    return records.flatMap(historyRounds)
  })
  let created = false
  for (const round of rounds) {
    const items = [...round.rows.map(row => ({ ...row, taskId: round.taskId })), ...(round.outstanding ?? [])]
      .filter(awaitingCreation)
    if (!items.length) continue
    const scope = { accountId, classId: round.classId }
    const result = await createUndoOperations(db, scope, itemsFor(items), {
      ...(runtime?.operationOptions ?? options), extraStores: [HISTORY_STORE],
      async afterCreateInTransaction(tx, scope, operations) {
        const history = await getHistory(tx, scope)
        // 建立復原前，原意圖可能已被同一作業的新一輪移進 outstanding。
        const current = history.find(item => item.taskId === round.taskId)
        if (!current || (await getClassStateInTransaction(tx, scope)).notCreated) throw stale()
        const remaining = [...current.rows, ...(current.outstanding ?? [])].filter(awaitingCreation)
        const undos = new Map(operations.map(operation => [operation.payload.target_op_id, operation]))
        if (operations.some(operation => !remaining.some(row => row.opId === operation.payload.target_op_id))) throw stale()
        const rows = current.rows.map(row => undos.has(row.opId) ? queuedUndo(row, undos.get(row.opId), true) : row)
        const outstanding = (current.outstanding ?? []).filter(row => !undos.has(row.opId))
        await putHistory(tx, history.map(item => item === current ? { ...current, rows, outstanding } : item))
      },
    })
    created ||= result.kind === 'created'
  }
  if (created) runtime?.wake()
  return created
}

export function startCheckinSettlementTracking(store, getRuntime) {
  registerSettlementObserver({ stores: [HISTORY_STORE], onSettlement: observeCheckinSettlement })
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
      if (await queueAutomaticCheckinUndos(db, accountId, getRuntime())) store.notifyDataChanged()
    } catch {
      // 仍有本機意圖，下次既有的資料刷新會重試。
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
