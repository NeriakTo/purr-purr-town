import { afterEach, expect, it, vi } from 'vitest'
import { deleteLocalLogin, saveLocalLogin } from '../storage/queue-storage.js'
import { deferred, fixture, flush, http, newToken, routes, scope, token, until } from './sync-runtime.test-helper.js'

let f
afterEach(async () => f?.close())

it('取消登出後依現有登入紀錄恢復送出與讀取', async () => {
  f = await fixture()
  await f.signIn()
  f.store.setCurrentClass(scope)
  f.runtime.start()
  await f.waitRead()
  await f.runtime.stopAndWait()
  await f.enqueue()

  f.runtime.resume()

  expect(f.runtime.getState().status).toBe('running')
  await f.drained()
  await until(() => f.readRecords().length === 2)
  expect(f.sendRecords()).toHaveLength(1)
  expect(f.store.getState().login.token).toBe(token)

  await f.runtime.stopAndWait()
  await deleteLocalLogin(f.db)
  f.store.notifyDataChanged()
  await until(() => !f.store.getState().login)
  f.runtime.resume()
  expect(f.runtime.getState().status).toBe('signed_out')
  expect(f.locks.request).toHaveBeenCalledTimes(2)
})

it('停妥前維持停止，換權杖後補喚醒非目前班級', async () => {
  f = await fixture()
  await f.signIn()
  const pausedScope = { ...scope, classId: '另一個測試班級' }
  const response = deferred()
  f.setHandler(request => {
    if (request.path !== routes.state || request.token !== token) return f.respond(request)
    if (request.body.class_id === pausedScope.classId) return http({ error: { code: 'CLASS_FORBIDDEN' } }, 403)
    return response.promise
  })
  f.store.setCurrentClass(pausedScope)
  f.runtime.start()
  await until(() => f.runtime.getReadState(pausedScope)?.status === 'paused')
  f.store.setCurrentClass(scope)
  await until(() => f.readRecords().some(({ body }) => body.class_id === scope.classId))

  const stopped = vi.fn()
  const done = f.runtime.stopAndWait().then(stopped)
  let statusWhileStopping
  try {
    await f.signIn(newToken)
    expect(stopped).not.toHaveBeenCalled()
    expect(f.locks.request).toHaveBeenCalledTimes(1)
    statusWhileStopping = f.runtime.getState().status
  } finally {
    response.resolve(f.respond({ path: routes.state, body: { class_id: scope.classId } }))
    await done
  }
  await f.waitRead()
  await flush()

  const renewedReads = f.readRecords().filter(request => request.token === newToken)
  expect({ statusWhileStopping, pausedClass: f.runtime.getReadState(pausedScope).status }).toEqual({
    statusWhileStopping: 'stopped', pausedClass: 'idle',
  })
  expect(f.runtime.getState().status).toBe('running')
  expect(f.locks.request).toHaveBeenCalledTimes(2)
  expect(renewedReads.map(({ body }) => body.class_id).sort()).toEqual([scope.classId, pausedScope.classId].sort())
})

it('權杖缺欄位或為空字串的登入紀錄不啟動同步', async () => {
  f = await fixture()
  f.store.setCurrentClass(scope)
  await saveLocalLogin(f.db, { accountId: scope.accountId })
  f.store.notifyDataChanged()
  await until(() => f.store.getState().login)
  f.runtime.start()
  const missingTokenStatus = f.runtime.getState().status

  await saveLocalLogin(f.db, { accountId: scope.accountId, token: '' })
  f.store.notifyDataChanged()
  await until(() => f.store.getState().login?.token === '')

  expect([missingTokenStatus, f.runtime.getState().status]).toEqual(['signed_out', 'signed_out'])
  expect(f.locks.request).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
})
