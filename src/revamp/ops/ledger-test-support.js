import { afterEach, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import {
  listOperations, openQueueDatabase, runStorageTransaction, saveLocalLogin,
} from '../storage/queue-storage.js'
import { createOperation, projectors } from './index.js'
import { readProjectedRows } from '../data/predicted-data.js'

export const scope = { accountId: '測試帳號', classId: '測試班級' }
export const student_id = '測試學生'
export const account = { entity: 'account', key: { student_id }, rev: 2, value: { balance: 10, total_earned: 20 } }

export function setupQueue() {
  const queue = {
    create: (type, input) => createOperation(queue.db, scope, type, input, queue.options),
    list: () => listOperations(queue.db, scope),
    project: () => readProjectedRows(queue.db, scope, projectors),
    seed: (...rows) => runStorageTransaction(queue.db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
      applyReadRowsInTransaction(tx, scope, rows)),
  }
  beforeEach(async () => {
    let index = 0
    queue.options = {
      randomUUID: () => '00000000-0000-4000-8000-' + String(++index).padStart(12, '0'),
      now: () => 0,
    }
    queue.db = await openQueueDatabase({ factory: new IDBFactory() })
    await saveLocalLogin(queue.db, { accountId: scope.accountId })
  })
  afterEach(() => queue.db.close())
  return queue
}
