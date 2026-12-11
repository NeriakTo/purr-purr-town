import { randomUUID } from 'node:crypto'
import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import {
  listOperations, openQueueDatabase, runStorageTransaction, saveLocalLogin,
} from '../storage/queue-storage.js'
import { createOperation } from './index.js'

test.each([
  { status: 'exempt', assignment_active: true },
  { status: 'leave', assignment_active: true },
  { status: 'pending', assignment_active: false },
])('繳交列為 %j 時記訂正預檢拒絕且不入列', async value => {
  const db = await openQueueDatabase()
  const scope = { accountId: '合成帳號', classId: '合成班級' }
  const key = { task_id: randomUUID(), student_id: '測試01' }
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
      applyReadRowsInTransaction(tx, scope, [{ entity: 'submission', key, rev: 1, value }]))
    expect(await createOperation(db, scope, 'correction.require', key, { randomUUID, now: () => 0 }))
      .toEqual({ kind: 'correction_submission_ineligible' })
    expect(await listOperations(db, scope)).toEqual([])
  } finally {
    db.close()
  }
})
