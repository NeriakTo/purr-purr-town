import { requestResult, runStorageTransaction } from '../storage/queue-storage.js'
import { listClassStatesInTransaction } from './read-storage.js'

function listByPrefix(db, store, index, prefix) {
  return runStorageTransaction(db, store, 'readonly', tx => listByPrefixInTransaction(tx, store, index, prefix))
}

function listByPrefixInTransaction(tx, store, index, prefix) {
  const range = IDBKeyRange.bound(prefix, [...prefix, []], false, true)
  return requestResult(tx.objectStore(store).index(index).getAll(range))
}

export function listStudentTransactions(db, { accountId, classId }, studentId) {
  return listByPrefix(db, 'readTransactions', 'byStudentTime', [accountId, classId, studentId])
}

export function listReadOperations(db, { accountId, classId }) {
  return listByPrefix(db, 'readOperations', 'byClassSequence', [accountId, classId])
}

export function listReadOperationsInTransaction(tx, { accountId, classId }) {
  return listByPrefixInTransaction(tx, 'readOperations', 'byClassSequence', [accountId, classId])
}

export function getDerivedState(db, { accountId, classId }) {
  return runStorageTransaction(db, 'derivedState', 'readonly', tx =>
    requestResult(tx.objectStore('derivedState').get([accountId, classId])))
}

export function listLocalClasses(db, accountId) {
  return runStorageTransaction(db, 'classState', 'readonly', tx =>
    listClassStatesInTransaction(tx, accountId))
}
