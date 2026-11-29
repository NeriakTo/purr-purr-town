import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { getClassStateInTransaction, getLocalLoginInTransaction, requestResult, runStorageTransaction } from '../storage/queue-storage.js'

// 讀取層在同一筆交易更新帳戶列與流水。一起讀取，避免把不同步的版本混進同一份匯出。
export function readWealth(db, scope) {
  const stores = ['confirmedRows', 'readTransactions', 'derivedState', 'classState', 'localLogin']
  return runStorageTransaction(db, stores, 'readonly', async tx => {
    const prefix = [scope.accountId, scope.classId]
    const range = IDBKeyRange.bound(prefix, [...prefix, []], false, true)
    const [rows, transactions, derived, state, login] = await Promise.all([
      listConfirmedRowsInTransaction(tx, scope),
      requestResult(tx.objectStore('readTransactions').index('byStudentTime').getAll(range)),
      requestResult(tx.objectStore('derivedState').get(prefix)),
      getClassStateInTransaction(tx, scope),
      getLocalLoginInTransaction(tx),
    ])
    if (login?.accountId !== scope.accountId) return null
    if (derived && Math.max(derived.class_seq, state.seenSeq) > (state.readSyncedSeq ?? 0)) return null
    if (rows.some(row => row.incomplete && (
      ['class', 'student', 'account'].includes(row.entity) ||
      (row.entity === 'setting' && ['semesterPeriods', 'currency'].includes(row.key.key))
    ))) return null
    return { rows, transactions, ledgerReady: Boolean(derived) }
  })
}
