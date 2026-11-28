import {
  getClassStateInTransaction, getLocalLoginInTransaction, listOperationsInTransaction,
  requestResult, runStorageTransaction, writeClassDataInTransaction,
} from '../storage/queue-storage.js'

export const HISTORY_STORE = 'checkInHistory'
const keyOf = ({ accountId, classId }) => [accountId, classId]

function getHistory(tx, scope) {
  return requestResult(tx.objectStore(HISTORY_STORE).get(keyOf(scope)))
}

export function saveCheckinHistory(tx, scope, model, operations) {
  const people = new Map(model.people.map(person => [person.id, person]))
  const rows = operations.map(operation => {
    const { student_id: studentId, status: mark, only_if_no_proposal: automatic = false } = operation.payload
    const { seat, name, status: before } = people.get(studentId)
    return {
      opId: operation.op_id, studentId, mark, automatic, before, seat, name,
      estimatedDeduction: mark === 'missing' ? model.penalty?.amount ?? null : 0,
    }
  })
  const first = operations[0]
  return requestResult(tx.objectStore(HISTORY_STORE).put({
    ...scope, roundId: first.op_id, batchId: first.batch_id, createdAt: first.createdAt,
    date: model.date, taskId: model.taskId, title: model.title, rows, hidden: false, restored: false,
  }))
}

export async function setCheckinHistoryVisibilityInTransaction(tx, scope, hidden, roundId) {
  const round = await getHistory(tx, scope)
  if (!round || round.hidden === hidden || (roundId && round.roundId !== roundId)) return false
  await requestResult(tx.objectStore(HISTORY_STORE).put({ ...round, hidden }))
  return true
}

export function setCheckinHistoryVisibility(db, scope, roundId, hidden) {
  return runStorageTransaction(db, ['localLogin', HISTORY_STORE], 'readwrite', tx =>
    writeClassDataInTransaction(tx, scope, () => setCheckinHistoryVisibilityInTransaction(tx, scope, hidden, roundId)))
}

export function readCheckinHistory(db, scope) {
  return runStorageTransaction(db, ['localLogin', HISTORY_STORE, 'queuedOps', 'classState'], 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== scope.accountId) return null
    const round = await getHistory(tx, scope)
    if (!round) return null
    const [queue, classState] = await Promise.all([listOperationsInTransaction(tx, scope), getClassStateInTransaction(tx, scope)])
    const byOperation = new Map(queue.map(operation => [operation.op_id, operation]))
    const rows = round.rows.map(row => {
      const operation = byOperation.get(row.opId)
      if (!operation || operation.type !== 'submission.set_status' ||
          operation.payload.task_id !== round.taskId || operation.payload.student_id !== row.studentId) return row
      return { ...row, original: { phase: operation.status, canAbandon: operation.status !== 'cancelling' } }
    })
    return { round: { ...round, rows }, notCreated: classState.notCreated }
  })
}
