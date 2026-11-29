import { afterEach, beforeEach, expect, it } from 'vitest'
import { completeFullRead, storeClassRead, storeCursorRead } from '../read/read-storage.js'
import { login, scope, state, testDatabase, transactionPage } from '../read/read-fixtures.test-helper.js'
import { saveClassState, saveLocalLogin } from '../storage/queue-storage.js'
import { readWealth } from './wealth-data.js'

let db
beforeEach(async () => { db = await testDatabase() })
afterEach(() => { db.close() })

it('兩個流水頁讀完前不供應榜單，已確認收據領先流水時也暫停', async () => {
  await storeClassRead(db, scope, state, true)
  expect(await readWealth(db, scope)).toBeNull()
  await storeCursorRead(db, scope, transactionPage)
  await completeFullRead(db, scope, state.class_seq)
  const snapshot = await readWealth(db, scope)
  expect(snapshot.ledgerReady).toBe(true)
  expect(snapshot.transactions.map(row => row.transaction_id).sort()).toEqual(
    [...state.transactions.items, ...transactionPage.items].map(row => row.transaction_id).sort(),
  )
  await saveClassState(db, scope, { seenSeq: state.class_seq + 1 })
  expect(await readWealth(db, scope)).toBeNull()
})

it('流水依帳號與班級讀取，換帳號後舊班讀不出來', async () => {
  const other = { ...scope, classId: scope.classId + '-other' }
  await storeClassRead(db, scope, state, true)
  await completeFullRead(db, scope, state.class_seq)
  expect((await readWealth(db, other)).transactions).toEqual([])
  await saveLocalLogin(db, { ...login, accountId: 'different-account' })
  expect(await readWealth(db, scope)).toBeNull()
})
