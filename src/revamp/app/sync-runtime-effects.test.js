import { afterEach, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { markSessionRequiresLogin } from '../session/session.js'
import { getLocalLogin } from '../storage/queue-storage.js'
import {
  authError, deferred, fixture, flush, gasUrl, http, newToken, relayError, relayHttp,
  routes, scope, token, until,
} from './sync-runtime.test-helper.js'

const fixtures = []
async function setup(options) {
  const f = await fixture(options)
  fixtures.push(f)
  return f
}
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(f => f.close()))
})

const readsClass = request => [routes.state, routes.changes].includes(request.path)
const sessionRequests = f => f.requests.filter(request => request.path === routes.session)
const failingReads = f => request => readsClass(request) || request.path === routes.session
  ? authError() : f.respond(request)

it('讀取登入過期查一次工作階段，標記後通知入口', async () => {
  const f = await setup()
  f.runtime.start()
  await f.signIn()
  f.setHandler(failingReads(f))
  f.store.setCurrentClass(scope)
  await until(() => f.store.getState().login?.requiresLogin)
  expect(sessionRequests(f).map(request => request.token)).toEqual([token])
  expect(await getLocalLogin(f.db)).toMatchObject({ token, requiresLogin: true })
  f.runtime.wake()
  await flush()
  expect(sessionRequests(f)).toHaveLength(1)
})

it('同一權杖查詢失敗後再次讀到登入過期也不查第二次', async () => {
  const f = await setup()
  f.runtime.start()
  await f.signIn()
  f.setHandler(request => {
    if (request.path === routes.session) return http({ error: { code: 'INTERNAL_ERROR' } }, 500)
    return failingReads(f)(request)
  })
  f.store.setCurrentClass(scope)
  await until(() => sessionRequests(f).length)
  await flush()
  expect((await getLocalLogin(f.db)).requiresLogin).toBe(false)
  f.runtime.wake()
  await until(() => f.readRecords().length === 2)
  await flush()
  expect(sessionRequests(f)).toHaveLength(1)
  await f.signIn(newToken)
  await until(() => sessionRequests(f).length === 2)
  expect(sessionRequests(f).map(request => request.token)).toEqual([token, newToken])
})

it('本機已標記的登入不查工作階段', async () => {
  const f = await setup()
  await f.signIn()
  await markSessionRequiresLogin({ db: f.db }, token)
  f.store.notifyDataChanged()
  await until(() => f.store.getState().login?.requiresLogin)
  f.runtime.start()
  f.store.setCurrentClass(scope)
  await f.waitRead()
  await flush()
  expect(f.runtime.getReadState(scope).result.kind).toBe('login_required')
  expect(sessionRequests(f)).toHaveLength(0)
  expect(f.readRecords()).toHaveLength(0)
})

it('查詢工作階段的舊回應不會標記新登入', async () => {
  const f = await setup()
  await f.signIn()
  const pending = deferred()
  f.setHandler(request => {
    if (request.path === routes.session) return pending.promise
    if (readsClass(request) && request.token === token) return authError()
    return f.respond(request)
  })
  f.runtime.start()
  f.store.setCurrentClass(scope)
  try {
    await until(() => sessionRequests(f).length)
    await f.signIn(newToken)
  } finally {
    pending.resolve(authError())
  }
  await flush()
  expect(await getLocalLogin(f.db)).toMatchObject({ token: newToken, requiresLogin: false })
  expect(sessionRequests(f)).toHaveLength(1)
})

it('跨分頁只送無資料訊息，收訊只增加另一分頁的版號一次', async () => {
  const factory = new IDBFactory()
  const peers = []
  const messages = []
  const openChannel = vi.fn(() => {
    const channel = new EventTarget()
    channel.postMessage = data => {
      messages.push(data)
      // 保留非同步語意，同時讓回送迴圈必定在測試內收斂。
      if (messages.length > 5) return
      for (const peer of peers) {
        if (peer !== channel) queueMicrotask(() => peer.dispatchEvent(new MessageEvent('message', { data })))
      }
    }
    peers.push(channel)
    return channel
  })
  const [first, second] = await Promise.all([
    setup({ factory, openChannel, locks: undefined }), setup({ factory, openChannel, locks: undefined }),
  ])
  await first.signIn()
  const op = await first.enqueue()
  first.store.setCurrentClass(scope)
  first.runtime.start()
  second.runtime.start()
  await first.waitRead()
  await flush()
  messages.length = 0
  const before = [first, second].map(f => f.store.getState().dataVersion)
  first.store.notifyDataChanged()
  await flush()
  expect([first, second].map(f => f.store.getState().dataVersion)).toEqual(before.map(value => value + 1))
  expect(openChannel.mock.calls).toEqual([['ppt-revamp-data-changed'], ['ppt-revamp-data-changed']])
  expect(messages).toEqual([null])
  for (const value of [token, scope.classId, op.op_id]) expect(JSON.stringify(messages)).not.toContain(value)
})

it('沒有跨分頁頻道時仍可啟動與讀取', async () => {
  const f = await setup({ openChannel: undefined })
  await f.signIn()
  f.runtime.start()
  f.store.setCurrentClass(scope)
  await f.waitRead()
  expect(f.readRecords()).toHaveLength(1)
})

it.each([401, 500])('判定離線會安排補讀，HTTP %i 使連線恢復', async status => {
  const f = await setup({ gasUrl })
  const isReady = f.runtime.operationOptions.isConnectionReady
  const offline = () => f.store.getState().syncInputs.offline
  const sendProbe = path => f.runtime.getTransport().send({ path, bodyText: '{}' })
  expect(offline()).toBe(false)
  expect(isReady()).toBe(false)
  await f.signIn()
  expect(isReady()).toBe(true)
  f.runtime.start()
  f.store.setCurrentClass(scope)
  await f.waitRead()
  f.setHandler(() => { throw new Error('測試連線失敗') })
  expect(await sendProbe('/probe')).toMatchObject({ kind: 'lost' })
  expect(f.requests.filter(request => request.path === '/probe').map(request => request.via)).toEqual(['direct', 'gas'])
  expect(offline()).toBe(true)
  expect(isReady()).toBe(false)
  await until(() => f.runtime.getReadState(scope).status === 'backoff')
  expect(f.readRecords().map(request => request.via)).toEqual(['direct', 'direct', 'gas'])

  f.setHandler(request => {
    if (request.via === 'direct') throw new Error('測試直連失敗')
    return relayError('RELAY_FORBIDDEN')
  })
  expect(await sendProbe('/probe')).toMatchObject({ kind: 'gas_error', code: 'RELAY_FORBIDDEN' })
  expect(offline()).toBe(true)
  expect(isReady()).toBe(false)

  f.setHandler(request => {
    if (request.via === 'direct') throw new Error('測試直連失敗')
    return relayHttp(http({}, status))
  })
  expect(await sendProbe('/probe')).toMatchObject({ kind: 'http', via: 'gas', status })
  expect(offline()).toBe(false)
  expect(isReady()).toBe(true)
  expect(await sendProbe('格式錯誤')).toMatchObject({ kind: 'lost', reason: 'invalid_path' })
  expect(isReady()).toBe(true)
})

it('轉送上游連不到會判離線', async () => {
  const f = await setup({ gasUrl })
  await f.signIn()
  f.setHandler(request => {
    if (request.via === 'direct') throw new Error('測試直連失敗')
    return relayError('UPSTREAM_UNREACHABLE')
  })
  await f.runtime.getTransport().send({ path: '/probe', bodyText: '{}' })
  expect(f.store.getState().syncInputs.offline).toBe(true)
  expect(f.runtime.operationOptions.isConnectionReady()).toBe(false)
})

it('恢復上線時只讀目前班級，不喚醒等登入的送出迴圈', async () => {
  const onlineEvents = new EventTarget()
  const f = await setup({ onlineEvents })
  await f.signIn()
  f.runtime.start()
  onlineEvents.dispatchEvent(new Event('online'))
  await flush()
  expect(f.readRecords()).toHaveLength(0)
  f.store.setCurrentClass(scope)
  await f.waitRead()
  onlineEvents.dispatchEvent(new Event('offline'))
  await flush()
  expect(f.readRecords()).toHaveLength(1)
  onlineEvents.dispatchEvent(new Event('online'))
  await until(() => f.readRecords().length === 2)
  await f.waitRead()

  await f.enqueue()
  f.setHandler(request => request.path === routes.submit ? authError() : f.respond(request))
  await until(f.clock.sleeping)
  await f.clock.advance(3000)
  await until(() => f.runtime.getState().sender?.status === 'waiting_login')
  onlineEvents.dispatchEvent(new Event('online'))
  await flush()
  expect(f.sendRecords()).toHaveLength(1)
})

it('只有前景定時讀目前班級，回到前景立刻讀', async () => {
  const visibility = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const change = state => {
    visibility.visibilityState = state
    visibility.dispatchEvent(new Event('visibilitychange'))
  }
  const f = await setup({ visibility })
  await f.signIn()
  f.runtime.start()
  f.store.setCurrentClass(scope)
  await f.waitRead()
  await f.clock.advance(30000)
  expect(f.readRecords()).toHaveLength(2)
  change('hidden')
  await f.clock.advance(90000)
  expect(f.readRecords()).toHaveLength(2)
  change('visible')
  await until(() => f.readRecords().length === 3)
  await f.waitRead()
  f.store.setCurrentClass(null)
  change('hidden')
  change('visible')
  await f.clock.advance(90000)
  expect(f.readRecords()).toHaveLength(3)
})
