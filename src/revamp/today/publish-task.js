import { classWriteMessages } from '../data/class-write-policy.js'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, readProjectedRows } from '../data/predicted-data.js'
import { createOperationBatch, projectors } from '../ops/index.js'
import { defaultTaskAssigneeIds } from '../ops/task.definitions.js'
import { listNeedsAttentionInTransaction, listOperationsInTransaction, requestResult, StorageError } from '../storage/queue-storage.js'
import { taskTypesOf } from './today-model.js'

const TYPE = 'task.create'
const TASK_FIELDS = ['title', 'task_type', 'published_on', 'due_on']

function matchesTask(candidate, input) {
  return candidate && TASK_FIELDS.every(field => candidate[field] === input[field]) &&
    (candidate.page_text ?? '') === (input.page_text ?? '')
}

function assigneesOf(rows, selectedIds) {
  const eligible = defaultTaskAssigneeIds(rows.filter(row => row.entity === 'student' && row.key && row.value))
  if (selectedIds === null) return eligible
  if (!Array.isArray(selectedIds)) return []
  const selected = new Set(selectedIds)
  const ids = eligible.filter(id => selected.has(id))
  return ids.length === selectedIds.length ? ids : []
}

export function validPublishDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function publishTask({ db, scope, input, selectedIds = null, knownTaskIds, isCurrent }) {
  const runtime = getSyncRuntime()
  try {
    const { rows } = await readProjectedRows(db, scope, projectors)
    if (!isCurrent()) return { kind: 'changed' }

    const assigneeIds = assigneesOf(rows, selectedIds)
    if (!assigneeIds.length || !taskTypesOf(rows).includes(input.task_type)) return { kind: 'changed' }

    const result = await createOperationBatch(db, scope, [{
      type: TYPE, input: { ...input, assignee_ids: assigneeIds },
    }], {
      randomUUID: () => globalThis.crypto.randomUUID(),
      now: Date.now,
      ...runtime?.operationOptions,
      extraStores: ['needsAttention'],
      async afterCreateInTransaction(tx, savedScope, [operation]) {
        const [confirmed, queue, attention] = await Promise.all([
          listConfirmedRowsInTransaction(tx, savedScope),
          listOperationsInTransaction(tx, savedScope),
          listNeedsAttentionInTransaction(tx, savedScope),
        ])
        if (!isCurrent()) throw new StorageError('PUBLISH_CHANGED', '班級或表單已切換')

        // 同一交易內檢查其他分頁先存入或剛成立的發布，避免產生第二筆。
        const priorQueue = queue.filter(item => item.op_id !== operation.op_id)
        const sameAttempt = item => item?.type === TYPE && matchesTask(item.payload, input)
        if (priorQueue.some(sameAttempt) || attention.some(item => sameAttempt(item.operation)) ||
            confirmed.some(row => row.entity === 'task' && !knownTaskIds.has(row.key.task_id) && matchesTask(row.value, input))) {
          throw new StorageError('PUBLISH_DUPLICATE', '已有同一份發布')
        }

        // 名冊可能在第一次讀取後更新；核對實際要指派的名單再讓交易完成。
        const current = projectRows(confirmed, priorQueue, projectors).rows
        const ids = assigneesOf(current, selectedIds)
        if (JSON.stringify(ids) !== JSON.stringify(assigneeIds) || !taskTypesOf(current).includes(input.task_type)) {
          throw new StorageError('PUBLISH_CHANGED', '班級發布資料已更新')
        }
        if (selectedIds === null) {
          // 只供本機顯示。日後名冊異動不會改變發布時已核對的全班選擇。
          await requestResult(tx.objectStore('queuedOps').put({ ...operation, publishForClass: true }))
        }
      },
    })
    if (result.kind === 'created') {
      appStore.notifyDataChanged()
      runtime?.wake()
      return { kind: 'created', operation: result.operations[0] }
    }
    if (result.code === 'CLASS_NOT_CREATED') return { kind: 'not_created' }
    if (classWriteMessages[result.code]) return { kind: classWriteMessages[result.code] }
    if (result.code === 'PUBLISH_DUPLICATE') return { kind: 'duplicate' }
    if (result.code === 'PUBLISH_CHANGED') return { kind: 'changed' }
    return { kind: 'save_failed' }
  } catch {
    return { kind: 'save_failed' }
  }
}
