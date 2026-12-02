import { afterEach, expect, it, vi } from 'vitest'
import { deferred, fixture, flush, http, routes, scope, until } from './sync-runtime.test-helper.js'
import {
  createOperations, deleteLocalLogin, listNeedsAttention, saveLocalLogin, updateOperation,
} from '../storage/queue-storage.js'
import * as readCoordinator from '../read/read-coordinator.js'
import { withScopeLogin } from '../session/login-identity.js'
import { getLocalLogin, saveClassState } from '../storage/queue-storage.js'
import { moveForbiddenCancellation, requestCancellation } from '../sender/cancellation.js'

const opened = []
async function setup(options) {
  const current = await fixture(options)
  opened.push(current)
  await current.signIn()
  return current
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map(current => current.close()))
})

const matchesOperation = ({ op_id, client_seq, payload }) => ({ op_id, client_seq, payload })

it('取消回覆班級權限不足且結果未知時保留同一筆待送原件', async () => {
  const f = await setup()
  const operation = await f.enqueue()
  await updateOperation(f.db, scope, operation.op_id, { status: 'cancelling', cancelCode: 'CLASS_FORBIDDEN' })
  await moveForbiddenCancellation({ db: f.db, clock: f.clock }, scope, operation.op_id)
  expect(await f.queue()).toMatchObject([{ ...matchesOperation(operation), status: 'cancelling' }])
  expect(await listNeedsAttention(f.db, scope)).toEqual([])
})

it('送出遇來源拒絕且同時要求取消時，保留原件直到取消結果可確認', async () => {
  const f = await setup()
  const operation = await f.enqueue()
  const submit = deferred()
  const cancel = deferred()
  f.setHandler(request => {
    if (request.path === routes.submit) return submit.promise
    if (request.path === routes.cancel) return cancel.promise
    return f.respond(request)
  })
  f.runtime.start()
  try {
    await until(() => f.sendRecords().length === 1)
    expect(await requestCancellation(f.runtime.getRequestContext(), scope, operation.op_id)).toEqual({ kind: 'updated' })
    submit.resolve(http({ error: { code: 'ORIGIN_FORBIDDEN' } }, 403))
    await until(() => f.requests.some(request => request.path === routes.cancel))
    expect(await f.queue()).toMatchObject([{ ...matchesOperation(operation), status: 'cancelling' }])
    expect(await listNeedsAttention(f.db, scope)).toEqual([])
    cancel.resolve(f.respond(f.requests.find(request => request.path === routes.cancel)))
    await f.drained()
  } finally {
    submit.resolve(http({ error: { code: 'ORIGIN_FORBIDDEN' } }, 403))
    cancel.resolve(http({ error: { code: 'SERVER_BUSY' } }, 503))
  }
})

it.each([
  ['送出', 'queued', 'lastCode', routes.submit],
  ['取消', 'cancelling', 'cancelCode', routes.cancel],
])('重連清除%s回應遺失的退避並保留限流期限', async (_name, status, codeField, path) => {
  const onlineEvents = new EventTarget()
  const f = await setup({ onlineEvents })
  const lost = await f.enqueue()
  const limited = await f.enqueue()
  const retryAt = f.clock.now() + 60_000
  await updateOperation(f.db, scope, lost.op_id, { status, [codeField]: 'RESPONSE_LOST', nextAttemptAt: retryAt })
  await updateOperation(f.db, scope, limited.op_id, { status, [codeField]: 'RATE_LIMITED', nextAttemptAt: retryAt })
  f.setHandler(request => request.path === path
    ? http({ error: { code: 'SERVER_BUSY' } }, 503) : f.respond(request))
  f.store.setCurrentClass(scope)
  f.runtime.start()
  await f.waitRead()
  await flush()
  expect(f.requests.filter(request => request.path === path)).toHaveLength(0)
  onlineEvents.dispatchEvent(new Event('online'))
  await until(() => f.requests.some(request => request.path === path))
  expect((await f.queue()).find(operation => operation.op_id === limited.op_id)?.nextAttemptAt).toBe(retryAt)
  const ids = f.requests.filter(request => request.path === path)
    .flatMap(({ body }) => body.ops?.map(operation => operation.op_id) ?? [body.op_id])
  expect(ids).toEqual([lost.op_id])
})

it('切回前景即喚醒送出並保留重讀', async () => {
  const visibility = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  const f = await setup({ visibility })
  f.store.setCurrentClass(scope)
  f.runtime.start()
  await f.waitRead()
  await flush()
  const previousReads = f.readRecords().length
  const [operation] = await createOperations(f.db, scope, [{ type: '測試操作', payload: {} }])
  visibility.visibilityState = 'visible'
  visibility.dispatchEvent(new Event('visibilitychange'))
  await flush()
  expect(f.readRecords()).toHaveLength(previousReads + 1)
  expect(f.sendRecords().flatMap(({ body }) => body.ops.map(item => item.op_id))).toEqual([operation.op_id])
})

it('舊暫停項目取得送出權後照原編號與順序送出', async () => {
  const f = await setup()
  const operation = await f.enqueue()
  await updateOperation(f.db, scope, operation.op_id, {
    status: 'paused', nextAttemptAt: f.clock.now() + 60_000, consecutiveInternalErrors: 5,
  })
  f.runtime.start()
  await f.drained()
  expect(f.sendRecords().flatMap(({ body }) => body.ops)).toMatchObject([matchesOperation(operation)])
})

it('登出和換帳號保留三筆原件，原帳號重登後照序送出', async () => {
  const f = await setup()
  const operations = [await f.enqueue(), await f.enqueue(), await f.enqueue()]
  await deleteLocalLogin(f.db)
  f.store.notifyDataChanged()
  f.runtime.start()
  await flush()
  expect(f.runtime.getState().status).toBe('signed_out')
  expect(await f.queue()).toMatchObject(operations.map(matchesOperation))
  await saveLocalLogin(f.db, { accountId: '測試帳號02', token: '42'.repeat(32) })
  f.store.notifyDataChanged()
  await until(() => f.runtime.getState().sender?.accountId === '測試帳號02')
  expect(f.runtime.getState().sender.classes).toEqual([])
  expect(f.sendRecords()).toEqual([])
  expect(await f.queue()).toMatchObject(operations.map(matchesOperation))
  await f.signIn()
  await f.drained()
  expect(f.sendRecords().flatMap(({ body }) => body.ops)).toMatchObject(operations.map(matchesOperation))
})

it('已送上去的現值優先，衝突與來源拒絕留證據，下一筆繼續送', async () => {
  const f = await setup()
  const conflict = await f.enqueue()
  const originDenied = await f.enqueue()
  const next = await f.enqueue()
  for (const operation of [conflict, originDenied, next]) {
    await updateOperation(f.db, scope, operation.op_id, { sendIndividually: true })
  }
  const current = { rev: 8, status: 'late' }
  f.setHandler(request => {
    const id = request.body.ops?.[0].op_id
    if (id === conflict.op_id) return http({
      class_seq: null, server_time: new Date(f.clock.now()).toISOString(),
      receipts: [{
        op_id: id, status: 'rejected', code: 'STALE_STATE', class_seq: null, committed_at: null,
        replayed: false, current, changes: [], warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
      }],
    })
    if (id === originDenied.op_id) return http({ error: { code: 'ORIGIN_FORBIDDEN' } }, 403)
    return f.respond(request)
  })
  f.runtime.start()
  await f.drained()
  expect(f.sendRecords().flatMap(({ body }) => body.ops.map(op => op.op_id)))
    .toEqual([conflict.op_id, originDenied.op_id, next.op_id])
  const history = await listNeedsAttention(f.db, scope)
  expect(history.sort((a, b) => a.operation.client_seq - b.operation.client_seq)).toMatchObject([
    { code: 'STALE_STATE', current, operation: matchesOperation(conflict) },
    { code: 'ORIGIN_FORBIDDEN', operation: matchesOperation(originDenied) },
  ])
})

it('重讀回呼只喚醒有效登入的現帳及班級代次', async () => {
  const create = readCoordinator.createReadCoordinator
  const notifyRead = vi.fn()
  const spy = vi.spyOn(readCoordinator, 'createReadCoordinator').mockImplementation(options => ({
    ...create(options), onReadNeeded: notifyRead,
  }))
  try {
    const f = await setup()
    f.runtime.start()
    await until(() => f.runtime.getState().status === 'running')
    const { onReadNeeded } = f.runtime.getRequestContext()
    const login = await getLocalLogin(f.db)
    await onReadNeeded(scope)
    expect(notifyRead).toHaveBeenCalledTimes(1)

    const before = f.requests.length
    await onReadNeeded({ ...scope, accountId: '測試另一帳號' })
    await onReadNeeded(withScopeLogin({ ...scope }, { ...login, workspaceId: '測試舊登入' }))
    await saveClassState(f.db, scope, { clearGeneration: 1 })
    await onReadNeeded(withScopeLogin({ ...scope, clearGeneration: 0 }, login))
    expect(notifyRead).toHaveBeenCalledTimes(1)
    expect(f.requests).toHaveLength(before)

    await f.runtime.stopAndWait()
    const afterStop = f.requests.length
    await onReadNeeded(scope)
    expect(notifyRead).toHaveBeenCalledTimes(1)
    expect(f.requests).toHaveLength(afterStop)
  } finally {
    spy.mockRestore()
  }
})
