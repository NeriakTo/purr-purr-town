import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { createOperationBatch } from '../ops/index.js'
import { createUndoOperations } from '../ops/undo.js'
import { lookupPassportCorrectionReceipt } from '../passport/passport-data.js'
import { markCancellationInTransaction } from '../sender/cancellation.js'
import { runStorageTransaction, StorageError } from '../storage/queue-storage.js'
import { findTask, OVERVIEW_STORES, readOverviewInTransaction } from './task-overview-data.js'
import { planStatus } from './task-overview-model.js'

const stale = () => new StorageError('OVERVIEW_STALE', '資料已變更')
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

export async function enqueueOverview(context, items, verify) {
  const { db, scope, isActive } = context
  if (!isActive()) return { kind: 'inactive' }
  try {
    const result = await createOperationBatch(db, scope, items, {
      ...operationOptions, extraStores: ['derivedState'],
      async afterCreateInTransaction(tx, _scope, operations) {
        const latest = await readOverviewInTransaction(tx, scope, new Set(operations.map(op => op.op_id)))
        if (!isActive() || !latest) throw stale()
        verify(latest, operations)
      },
    })
    if (result.kind === 'created') publishOverviewChange()
    return result
  } catch {
    return { kind: 'storage_error' }
  }
}

export async function changeOverviewStatus(context, card, selected, status) {
  const plan = planStatus(card, selected, status)
  const items = plan.allowed.map(person => ({
    type: 'submission.set_status', input: { task_id: card.id, student_id: person.id, status },
  }))
  if (!items.length) return { kind: 'empty', plan }
  const result = await enqueueOverview(context, items, (latest, operations) => {
    const target = findTask(latest, card.id)
    if (!target || target.voided || !sameVersion(card.version, target.version)) throw stale()
    const byPerson = new Map(target.people.map(person => [person.id, person]))
    for (const [index, person] of plan.allowed.entries()) {
      const row = byPerson.get(person.id)
      if (!row || !sameVersion(row.version, person.version) || !sameVersion(row.version, operations[index].expect) ||
          row.proposal !== person.proposal || (row.restricted && status !== 'makeup')) throw stale()
    }
  })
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
  if (event?.outcome === 'committed') return summarizeOperation({ ...event, status: 'committed' })
  if (data?.queue.some(op => op.op_id === opId)) return { kind: 'pending' }
  const attention = data?.attention.find(record => record.operation.op_id === opId)
  if (attention) return { kind: 'rejected', attention }
  if (event?.outcome === 'cancelled') return { kind: 'cancelled' }
  return { kind: 'unknown' }
}

export async function abandonOverviewOperations({ db, scope, isActive }, opIds) {
  try {
    const changed = await runStorageTransaction(db, OVERVIEW_STORES, 'readwrite', async tx => {
      const data = await readOverviewInTransaction(tx, scope)
      if (!data || data.notCreated || !isActive()) throw stale()
      const updated = []
      const queue = new Map(data.queue.map(op => [op.op_id, op]))
      for (const id of opIds) {
        if (!queue.has(id)) continue
        if (await markCancellationInTransaction(tx, scope, id) === 'updated') updated.push(id)
      }
      if (!isActive()) throw stale()
      return updated
    })
    if (changed.length) publishOverviewChange()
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
      ...operationOptions, extraStores: ['derivedState'],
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
  if (result.code === 'CLASS_NOT_CREATED') return '這個班沒有建成，不能再記'
  if (result.code === 'OVERVIEW_STALE') return '資料已變更，請重新確認。'
  return '有變更未送成。'
}
