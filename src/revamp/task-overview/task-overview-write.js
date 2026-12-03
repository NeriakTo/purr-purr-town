import { classWriteMessages } from '../data/class-write-policy.js'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { receiptAmounts } from '../checkin-result/result-evidence.js'
import { createOperationBatch } from '../ops/index.js'
import { createUndoOperations } from '../ops/undo.js'
import { lookupPassportCorrectionReceipt } from '../passport/passport-data.js'
import { markCancellationInTransaction } from '../sender/cancellation.js'
import { getDraftInTransaction, runStorageTransaction, saveDraftInTransaction, StorageError } from '../storage/queue-storage.js'
import { historyExtraStores, loadHistoryGuards } from '../village-history/history-data.js'
import { HISTORY_CHANGED, staleHistory } from '../village-history/history-write.js'
import { findTask, OVERVIEW_STORES, readOverviewInTransaction } from './task-overview-data.js'
import { planStatus } from './task-overview-model.js'

const stale = () => new StorageError('OVERVIEW_STALE', '資料已變更')
export const TASK_RESTORE_DRAFT = 'task-overview-restore'
export const operationOptions = { randomUUID: () => globalThis.crypto.randomUUID(), now: Date.now }
export const sameVersion = (left, right) => Boolean(left && right && left.rev === right.rev && left.after_op === right.after_op)

export function requireVersion(current, basis, operation, voided) {
  if (current?.voided !== voided || !sameVersion(basis.version, current.version) ||
      !sameVersion(current.version, operation.expect)) throw stale()
}

export function publishOverviewChange() {
  appStore.notifyDataChanged()
  getSyncRuntime()?.wake()
}

export async function enqueueOverview(context, items, verify, extraStores = []) {
  const { db, scope, isActive } = context
  if (!isActive()) return { kind: 'inactive' }
  try {
    const result = await createOperationBatch(db, scope, items, {
      ...operationOptions, extraStores: [...OVERVIEW_STORES, ...extraStores],
      async afterCreateInTransaction(tx, _scope, operations) {
        const latest = await readOverviewInTransaction(tx, scope, new Set(operations.map(op => op.op_id)))
        if (!isActive() || !latest) throw stale()
        await verify(latest, operations, tx)
      },
    })
    if (result.kind === 'created') publishOverviewChange()
    return result
  } catch {
    return { kind: 'storage_error' }
  }
}

export async function changeOverviewStatus(context, card, selected, status) {
  const plan = planStatus(card, selected.filter(person => person.status !== status), status)
  const items = plan.allowed.map(person => ({
    type: 'submission.set_status', input: { task_id: card.id, student_id: person.id, status },
  }))
  if (!items.length) return { kind: 'empty', plan }
  const result = await enqueueOverview(context, items, async (latest, operations, tx) => {
    const target = findTask(latest, card.id)
    if (!target || target.voided || !sameVersion(card.version, target.version)) throw stale()
    const guard = await loadHistoryGuards(tx, context.scope, latest)
    const byPerson = new Map(target.people.map(person => [person.id, person]))
    for (const [index, person] of plan.allowed.entries()) {
      const row = byPerson.get(person.id)
      if (!row || !sameVersion(row.version, person.version) || !sameVersion(row.version, operations[index].expect) ||
          (row.restricted && (status !== 'makeup' || row.version.rev === 0))) throw stale()
      if (guard.blocked(target, row)) throw staleHistory()
    }
  }, historyExtraStores)
  return { ...result, plan }
}

export function summarizeOperation(receipt, transactions = []) {
  if (!receipt || receipt.status !== 'committed') return { kind: receipt?.status ?? 'unknown', receipt, amount: null }
  const ids = receipt.result?.transactions
  const byId = new Map(transactions.map(tx => [tx.transaction_id, tx.amount]))
  const reversed = receipt.result?.effects_reversed
  const amount = Array.isArray(ids) && ids.length && ids.every(id => Number.isFinite(byId.get(id)))
    ? ids.reduce((total, id) => total + byId.get(id), 0)
    : receipt.type === 'task.void' && Array.isArray(ids) && ids.length > 0 && ids.length === reversed?.length &&
      reversed.every(effect => Number.isFinite(effect.effective_amount))
      ? -reversed.reduce((total, effect) => total + effect.effective_amount, 0) : null
  return { kind: 'committed', receipt, amount }
}

export function summarizeStatusResult(states) {
  return {
    committed: states.filter(state => state.kind === 'committed' && state.receipt?.result?.noop === false).length,
    pending: states.filter(state => state.kind === 'pending' || state.kind === 'unknown').length,
    rejected: states.filter(state => ['rejected', 'held', 'programmer_error'].includes(state.kind)).length,
  }
}

export function outcomeOf(data, events, opId) {
  const event = events[opId]
  if (event?.outcome === 'committed') {
    const receipt = { ...event, status: 'committed' }
    return summarizeOperation(receipt)
  }
  if (data?.queue.some(op => op.op_id === opId)) return { kind: 'pending' }
  const attention = data?.attention?.find(record => record.operation.op_id === opId)
  if (attention) return { kind: 'rejected', attention }
  if (['cancelled', 'rejected', 'held', 'programmer_error'].includes(event?.outcome)) return { kind: event.outcome }
  return { kind: 'unknown' }
}

export function statusDeduction(outcomes, taskId, estimates) {
  let actual = 0
  let pending = 0
  for (const [index, state] of outcomes.entries()) {
    if (state.kind === 'committed') {
      if (state.receipt.result?.noop) continue
      const amount = receiptAmounts(state.receipt, taskId).deduction
      if (amount === null) return null
      actual += amount
    } else if (state.kind === 'pending' || state.kind === 'unknown') {
      const amount = estimates[index]
      if (amount == null) return null
      pending += amount
    }
  }
  return { actual, pending }
}

export function estimateStatusDeduction(data, person, status) {
  if (person.queued || person.restricted || ['missing', 'late'].includes(person.status)) return null
  if (!['missing', 'late'].includes(status)) return 0
  const rules = data?.rows.filter(row => row.entity === 'rule' && !row.incomplete &&
    row.value.kind === 'event' && row.value.event === 'submission.' + status && row.value.disabled === false)
  const rule = rules?.length === 1 && rules[0]
  const amount = rule?.value?.amount
  return rule && !rule.pendingOperations?.length && Number.isSafeInteger(amount) && amount <= 0 ? -amount : null
}

export async function abandonOverviewOperations({ db, scope, isActive }, opIds, restoreTask = false) {
  try {
    const stores = restoreTask ? [...OVERVIEW_STORES, 'checkInDrafts'] : OVERVIEW_STORES
    const changed = await runStorageTransaction(db, stores, 'readwrite', async tx => {
      const data = await readOverviewInTransaction(tx, scope)
      if (!data || !isActive()) throw stale()
      const updated = []
      const queue = new Map(data.queue.map(op => [op.op_id, op]))
      for (const id of opIds) {
        const op = queue.get(id)
        if (!op || (restoreTask && op.type !== 'task.void')) continue
        const result = await markCancellationInTransaction(tx, scope, id)
        if (result === 'updated' || (restoreTask && result === 'already_cancelling')) updated.push(id)
      }
      if (restoreTask && updated.length && !data.writeReason) {
        const draft = await getDraftInTransaction(tx, scope, TASK_RESTORE_DRAFT) ?? {}
        for (const id of updated) draft[id] = queue.get(id).payload.task_id
        await saveDraftInTransaction(tx, scope, TASK_RESTORE_DRAFT, draft)
      }
      if (!isActive()) throw stale()
      return { ids: updated, abandonOnly: Boolean(data.writeReason) }
    })
    if (changed.ids.length) publishOverviewChange()
    return changed
  } catch {
    return null
  }
}

export async function undoOverviewOperations(context, operations, lookup = lookupPassportCorrectionReceipt) {
  const { db, scope, isActive } = context
  try {
    const receipts = await Promise.all(operations.map(op => lookup(db, scope, op.op_id)))
    if (!isActive()) return { kind: 'inactive' }
    if (receipts.some(receipt => !receipt || !['committed', 'cancelled', 'rejected'].includes(receipt.status))) {
      return { kind: 'unknown' }
    }
    const items = operations.flatMap((op, index) => {
      const receipt = receipts[index]
      return receipt.status === 'committed' && receipt.result?.noop === false
        ? [{ originalOperation: op, originalReceipt: receipt }] : []
    })
    if (!items.length) return { kind: 'empty' }
    const result = await createUndoOperations(db, scope, items, {
      ...operationOptions, extraStores: OVERVIEW_STORES,
      async afterCreateInTransaction(tx, _scope, undos) {
        const latest = await readOverviewInTransaction(tx, scope, new Set(undos.map(op => op.op_id)))
        if (!isActive() || !latest || items.some(({ originalOperation }) => findTask(latest, originalOperation.payload.task_id)?.voided)) {
          throw stale()
        }
      },
    })
    if (result.kind === 'created') publishOverviewChange()
    return result
  } catch {
    return { kind: 'storage_error' }
  }
}

export function overviewWriteMessage(result) {
  if (classWriteMessages[result.code]) return classWriteMessages[result.code]
  if (result.code === 'HISTORY_STALE') return HISTORY_CHANGED
  if (result.code === 'OVERVIEW_STALE') return '資料已變更，請重新確認。'
  return '有變更未送成。'
}
