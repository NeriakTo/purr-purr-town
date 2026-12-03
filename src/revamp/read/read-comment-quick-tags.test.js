import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { getAccountSetting, saveLocalLogin } from '../storage/queue-storage.js'
import { createReadSync } from './read-sync.js'
import { classes, connection, deferred, login, now, scope, testDatabase } from './read-fixtures.test-helper.js'

let db
const name = 'commentQuickTags'
const subject = '綜合活動'
const item = (rev, tags = ['測試標籤' + rev]) => ({ subject, rev, tags, last_op_id: crypto.randomUUID() })
const snapshot = (...rows) => ({ ...classes, comment_quick_tags: rows })
const cached = () => getAccountSetting(db, scope.accountId, name)

beforeEach(async () => { db = await testDatabase() })
afterEach(() => db.close())

test('確認空快照與未知可區分，缺欄、壞格式及舊版不覆蓋新版', async () => {
  const recent = item(5, [])
  const sync = createReadSync({ db, transport: connection(classes, snapshot(), snapshot(recent),
    snapshot(item(4)), snapshot(), snapshot(item(6, [1]))), now })
  await sync.readClasses(scope.accountId)
  expect(await cached()).toBeUndefined()
  await sync.readClasses(scope.accountId)
  expect(await cached()).toEqual([])
  await sync.readClasses(scope.accountId)
  expect(await cached()).toEqual([recent])
  for (let index = 0; index < 3; index++) {
    await sync.readClasses(scope.accountId)
    expect(await cached()).toEqual([recent])
  }
})

test('較晚抵達的快照及換帳號回應不能覆蓋已確認資料', async () => {
  const delayed = deferred()
  const switched = deferred()
  const recent = item(7, null)
  const transport = connection(delayed.promise, snapshot(recent), switched.promise)
  const sync = createReadSync({ db, transport, now })
  const oldRead = sync.readClasses(scope.accountId)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  await sync.readClasses(scope.accountId)
  delayed.resolve(snapshot(item(6)))
  await oldRead
  expect(await cached()).toEqual([recent])
  const pending = sync.readClasses(scope.accountId)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(3))
  await saveLocalLogin(db, { ...login, accountId: '測試老師02' })
  switched.resolve(snapshot(item(8)))
  expect(await pending).toMatchObject({ kind: 'account_changed' })
  expect(await cached()).toEqual([recent])
  expect(await getAccountSetting(db, '測試老師02', name)).toBeUndefined()
})
