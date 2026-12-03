import { afterEach, expect, test, vi } from 'vitest'
import { getAccountSetting } from '../storage/queue-storage.js'
import { classes } from '../read/read-fixtures.test-helper.js'
import { deferred, fixture, flush, http, scope, until } from './sync-runtime.test-helper.js'

const classesPath = '/api/v2/read/classes'
const setting = 'commentQuickTags'
const row = rev => ({
  subject: '綜合活動', tags: ['測試最新標籤' + rev], rev,
  last_op_id: '79a43f00-5247-42ef-b50a-933f38a29e99',
})
const snapshot = rev => http({ ...classes, comment_quick_tags: [row(rev)] })
const requests = f => f.requests.filter(request => request.path === classesPath)
let f
afterEach(async () => f?.close())

test('直接進班、重開、網路重連與開窗前景刷新，合併同輪帳號請求', async () => {
  const onlineEvents = new EventTarget()
  const visibility = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const first = deferred()
  f = await fixture({ onlineEvents, visibility })
  await f.signIn()
  let revision = 1
  f.setHandler(request => {
    if (request.path !== classesPath) return f.respond(request)
    if (requests(f).length === 1) return first.promise
    return snapshot(++revision)
  })
  f.runtime.start()
  f.store.setCurrentClass(scope)
  await until(() => requests(f).length === 1)
  const current = f.store.getState().scope
  const status = vi.fn()
  const stop = f.runtime.watchQuickTags(current, status)
  const refresh = f.runtime.refreshQuickTags(current)
  first.resolve(snapshot(1))
  expect(await refresh).toBe(true)
  expect(requests(f)).toHaveLength(1)
  expect(await getAccountSetting(f.db, scope.accountId, setting)).toEqual([row(1)])
  const reach = rev => until(async () =>
    (await getAccountSetting(f.db, scope.accountId, setting))?.[0].rev === rev)
  onlineEvents.dispatchEvent(new Event('online'))
  await reach(2)
  for (const value of ['hidden', 'visible']) {
    visibility.visibilityState = value
    visibility.dispatchEvent(new Event('visibilitychange'))
  }
  await reach(3)
  expect(requests(f)).toHaveLength(3)
  stop()
  const stopAgain = f.runtime.watchQuickTags(current, vi.fn())
  await reach(4)
  stopAgain()
  expect(status).toHaveBeenCalledWith(true)
  expect(requests(f)).toHaveLength(4)
})

test('切班後舊班延遲快照不得寫入現在的帳號基線', async () => {
  const delayed = deferred()
  f = await fixture()
  await f.signIn()
  f.setHandler(request => {
    if (request.path !== classesPath) return f.respond(request)
    return requests(f).length === 1 ? delayed.promise : snapshot(1)
  })
  f.runtime.start()
  f.store.setCurrentClass(scope)
  await until(() => requests(f).length === 1)
  const pending = f.runtime.refreshQuickTags(f.store.getState().scope)
  f.store.setCurrentClass({ ...scope, classId: '測試另一班' })
  await until(async () => (await getAccountSetting(f.db, scope.accountId, setting))?.[0].rev === 1)
  delayed.resolve(snapshot(4))
  expect(await pending).toBe(false)
  await flush()
  expect(await getAccountSetting(f.db, scope.accountId, setting)).toEqual([row(1)])
})
