import { classWriteMessages } from '../data/class-write-policy.js'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { createOperation, projectors } from '../ops/index.js'
import {
  listOperationsInTransaction, resolveExpectInTransaction, runStorageTransaction, StorageError, writeClassDataInTransaction,
} from '../storage/queue-storage.js'

export const TASK_EDIT_LABELS = Object.freeze({
  title: '任務名稱', task_type: '任務類型', page_text: '頁碼', due_on: '截止日',
})

const fields = Object.keys(TASK_EDIT_LABELS)
const sameExpect = (left, right) => left.rev === right.rev && left.after_op === right.after_op
const taskValue = (row, key) => key === 'page_text' ? row?.[key] || null : row?.[key]

export function changedTaskFields(values, baseline) {
  return Object.fromEntries(fields
    .filter(key => Object.hasOwn(values, key) && taskValue(values, key) !== taskValue(baseline, key))
    .map(key => [key, taskValue(values, key)]))
}

export function editSnapshot(row) {
  if (!row || row.incomplete || row.value?.voided || !Number.isSafeInteger(row.rev) || row.rev <= 0 ||
      row.pendingOperations?.some(operation => operation.status === 'cancelling')) return null
  const pending = row.pendingOperations?.at(-1)
  return {
    rev: row.rev, value: row.value, expect: pending ? { after_op: pending.op_id } : { rev: row.rev },
    seenOperations: row.pendingOperations?.map(operation => operation.op_id) ?? [],
  }
}

function editChanged() {
  return new StorageError('TASK_EDIT_CHANGED', '班級資料已更新')
}

async function planEdit(tx, scope, taskId, snapshot, input) {
  const target = { entity: 'task', key: { task_id: taskId } }
  const matches = row => row.entity === target.entity && row.key.task_id === taskId
  const [confirmed, queue, expect] = await Promise.all([
    listConfirmedRowsInTransaction(tx, scope), listOperationsInTransaction(tx, scope),
    resolveExpectInTransaction(tx, scope, target),
  ])
  const base = confirmed.find(matches)
  const visible = editSnapshot(projectRows(confirmed, queue, projectors).rows.find(matches))
  if (!visible || !sameExpect(expect, visible.expect) ||
      Object.keys(changedTaskFields(snapshot.value, visible.value)).length) throw editChanged()

  const confirmedAsShown = base.rev === snapshot.rev ||
    (base.rev > snapshot.rev && snapshot.seenOperations.includes(base.last_op_id))
  const samePredecessor = sameExpect(expect, snapshot.expect) && confirmedAsShown
  const settledAsShown = snapshot.expect.after_op && expect.rev > snapshot.rev &&
    base.last_op_id === snapshot.expect.after_op
  if (!samePredecessor && !settledAsShown) throw editChanged()

  const changes = changedTaskFields(input, visible.value)
  const payload = expect.after_op ? { ...changedTaskFields(input, base.value), ...changes } : changes
  return { expect, payload }
}

const scopeChanges = new Set(['TASK_EDIT_CHANGED', 'STALE_LOGIN', 'STALE_CLASS', 'LOGIN_REQUIRED', 'ACCOUNT_MISMATCH'])

const readStores = ['localLogin', 'classState', 'confirmedRows', 'queuedOps', 'queuedTargets']

export async function saveTaskEdit({ db, scope, taskId, snapshot, input, isCurrent }) {
  const runtime = getSyncRuntime()
  try {
    if (!isCurrent()) return 'changed'
    if (!Object.keys(changedTaskFields(input, snapshot.value)).length) return 'unchanged'
    async function trySave() {
      const plan = await runStorageTransaction(db, readStores, 'readonly',
        tx => writeClassDataInTransaction(tx, scope, () => planEdit(tx, scope, taskId, snapshot, input)))
      return createOperation(db, scope, 'task.update', { task_id: taskId, ...plan.payload }, {
        randomUUID: () => globalThis.crypto.randomUUID(), now: Date.now, ...runtime?.operationOptions,
        async checkCreateInTransaction(tx, savedScope) {
          if (!isCurrent()) throw editChanged()
          const current = await planEdit(tx, savedScope, taskId, snapshot, input)
          if (!sameExpect(current.expect, plan.expect) || JSON.stringify(plan.payload) !== JSON.stringify(current.payload)) {
            return { kind: 'plan_moved' }
          }
        },
      })
    }
    // 已看過的操作可能恰好在兩個交易間成立。以同一開窗快照重新核對。
    let result = await trySave()
    if (result.kind === 'plan_moved') result = await trySave()
    if (result.kind === 'created') {
      await runStorageTransaction(db, ['localLogin', 'classState'], 'readonly', tx =>
        writeClassDataInTransaction(tx, scope, () => {
          if (isCurrent()) {
            appStore.notifyDataChanged()
            runtime?.wake()
          }
        }))
      return 'created'
    }
    if (result.code === 'CLASS_NOT_CREATED') return 'not_created'
    if (classWriteMessages[result.code]) return classWriteMessages[result.code]
    return result.kind === 'plan_moved' || scopeChanges.has(result.code) ? 'changed' : 'save_failed'
  } catch (error) {
    return scopeChanges.has(error?.code) ? 'changed' : 'save_failed'
  }
}
