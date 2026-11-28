import { requestResult, runStorageTransaction, serializeEntityKey } from '../storage/queue-storage.js'

const resultsByDatabase = new WeakMap()
const listeners = new Set()

export const publishScopeKey = scope => JSON.stringify([scope?.accountId, scope?.classId])

export function subscribePublishResult(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getPublishResult(db, scope) {
  return resultsByDatabase.get(db)?.get(publishScopeKey(scope)) ?? null
}

export function setPublishResult(db, scope, result) {
  const key = publishScopeKey(scope)
  let results = resultsByDatabase.get(db)
  if (!results) {
    results = new Map()
    resultsByDatabase.set(db, results)
  }
  if (result) results.set(key, result)
  else results.delete(key)
  for (const listener of listeners) listener()
}

export async function readPublishStatus(db, scope, { opId, taskId }) {
  const prefix = [scope.accountId, scope.classId]
  const taskKey = [...prefix, 'task', serializeEntityKey({ task_id: taskId })]
  return runStorageTransaction(db, ['confirmedRows', 'needsAttention', 'queuedOps'], 'readonly', async tx => {
    const [task, attention, queued] = await Promise.all([
      requestResult(tx.objectStore('confirmedRows').get(taskKey)),
      requestResult(tx.objectStore('needsAttention').get([...prefix, opId])),
      requestResult(tx.objectStore('queuedOps').get(opId)),
    ])
    // 重讀可能沒有 last_op_id，作業鍵是這筆建立操作專用的唯一鍵。
    if (task?.value && !task.incomplete &&
        (task.rev > 1 || (task.rev === 1 && (!task.last_op_id || task.last_op_id === opId)))) return 'committed'
    if (attention) return 'attention'
    if (!queued) return 'awaiting_result'
    return 'pending'
  })
}
