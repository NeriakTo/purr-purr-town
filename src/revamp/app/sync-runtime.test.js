import { afterEach, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { listConfirmedRows } from '../data/confirmed-data.js'
import { requestCancellation } from '../sender/cancellation.js'
import { lookupOperations } from '../sender/lookup.js'
import { deleteLocalLogin, getClassState, getLocalLogin, saveClassState, saveLocalLogin } from '../storage/queue-storage.js'
import { readSyncSummary } from '../status/sync-summary.js'
import {
  authError, deferred, fixture, flush, gasUrl, newToken, origin, relayError, relayHttp,
  relayPass, routes, scope, submissionKey, token, until,
} from './sync-runtime.test-helper.js'

let f
afterEach(async () => f?.close())

const senderStatus = () => f.runtime.getState().sender?.status
const readVersion = () => f.store.getState().dataVersion

async function prepareExpired({ select = false } = {}) {
  f = await fixture()
  f.runtime.start()
  await f.signIn()
  await f.enqueue()
  f.setHandler(request => request.path === routes.submit ? authError() : f.respond(request))
  await until(f.clock.sleeping)
  await f.clock.advance(3000)
  await until(() => senderStatus() === 'waiting_login' && f.store.getState().login?.requiresLogin)
  if (select) {
    f.store.setCurrentClass(scope)
    await until(() => f.runtime.getReadState(scope)?.status === 'paused')
  }
}

it('未設定時保留待送且不取鎖、不發請求', async () => {
  const factory = new IDBFactory()
  const configured = await fixture({ factory })
  let operation
  try {
    await configured.signIn()
    operation = await configured.enqueue()
  } finally {
    await configured.close()
  }
  f = await fixture({ factory, backendOrigin: '' })
  f.store.setCurrentClass(scope)
  f.runtime.start()
  f.runtime.start()
  await f.clock.advance(9000)
  expect(f.runtime.getState().status).toBe('not_configured')
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.locks.request).not.toHaveBeenCalled()
  expect(await f.queue()).toEqual([operation])
  expect(f.report).toHaveBeenCalledTimes(1)
})

it('登入才取鎖，輪詢送出真實操作並套用收據', async () => {
  f = await fixture()
  f.runtime.start()
  await flush()
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.locks.request).not.toHaveBeenCalled()
  await f.signIn()
  await until(f.clock.sleeping)
  const operation = await f.enqueue()
  f.store.notifyDataChanged()
  const version = readVersion()
  await f.clock.advance(2999)
  expect(f.sendRecords()).toHaveLength(0)
  await f.clock.advance(1)
  await f.drained()
  expect(f.locks.request).toHaveBeenCalledTimes(1)
  expect(f.sendRecords()[0].body.ops[0].op_id).toBe(operation.op_id)
  expect(await listConfirmedRows(f.db, scope)).toEqual(expect.arrayContaining([
    expect.objectContaining({ entity: 'submission', key: submissionKey, value: expect.objectContaining({ status: 'missing' }) }),
  ]))
  expect(readVersion()).toBeGreaterThan(version)
})

it('啟動時已有登入與待送會立刻送出', async () => {
  f = await fixture()
  await f.signIn()
  await f.enqueue()
  f.runtime.start()
  await f.drained()
  expect(f.sendRecords()).toHaveLength(1)
})

it('跳號收據觸發增量補讀，再通知資料版號', async () => {
  f = await fixture()
  await f.signIn()
  await f.enqueue()
  await saveClassState(f.db, scope, { appliedSeq: 3, seenSeq: 3, readSyncedSeq: 3 })
  f.setSeq(5)
  const version = readVersion()
  f.runtime.start()
  await f.waitRead()
  expect(f.readRecords()).toEqual([expect.objectContaining({ path: routes.changes,
    body: { class_id: scope.classId, since_seq: 3 },
  })])
  expect(await getClassState(f.db, scope)).toMatchObject({ readSyncedSeq: 5 })
  expect(readVersion()).toBeGreaterThan(version)
})

it('進班與換班各讀一次，單純資料通知不再讀', async () => {
  f = await fixture()
  f.runtime.start()
  await f.signIn()
  f.store.setCurrentClass(scope)
  await f.waitRead()
  for (let count = 0; count < 5; count++) f.store.notifyDataChanged()
  await flush()
  expect(f.readRecords()).toHaveLength(1)
  const other = { ...scope, classId: '另一個測試班級' }
  f.store.setCurrentClass(other)
  await f.waitRead(other)
  expect(f.readRecords().map(({ body }) => body.class_id)).toEqual([scope.classId, other.classId])
})

it('登入過期只標記，三次重看都不重送', async () => {
  await prepareExpired()
  expect(await getLocalLogin(f.db)).toMatchObject({ token, requiresLogin: true })
  expect(f.store.getState().login.requiresLogin).toBe(true)
  expect(await readSyncSummary(f.db, scope, { now: f.clock.now() })).toMatchObject({ login: true })
  expect(await f.queue()).toHaveLength(1)
  await f.clock.advance(9000)
  expect(f.sendRecords()).toHaveLength(1)
})

it('舊請求的登入過期不標到新權杖', async () => {
  f = await fixture()
  await f.signIn()
  await f.enqueue()
  const oldResponse = deferred()
  f.setHandler(request => request.path === routes.submit && request.token === token
    ? oldResponse.promise : f.respond(request))
  f.runtime.start()
  await until(() => f.sendRecords().length === 1)
  try {
    await f.signIn(newToken)
  } finally {
    oldResponse.resolve(authError())
  }
  await f.drained()
  expect(await getLocalLogin(f.db)).toMatchObject({ token: newToken, requiresLogin: false })
})

it('重新登入立即重送，並解除讀取暫停', async () => {
  await prepareExpired({ select: true })
  f.setHandler(f.respond)
  const time = f.clock.now()
  await f.signIn(newToken)
  await f.drained()
  await until(() => f.runtime.getReadState(scope).result?.kind === 'success')
  expect(f.clock.now()).toBe(time)
  expect(f.sendRecords().map(request => request.token)).toEqual([token, newToken])
  expect(f.readRecords()).toHaveLength(1)
})

it('相同登入值的五次通知不重新取鎖、不喚醒', async () => {
  await prepareExpired()
  const listener = vi.fn()
  const before = f.runtime.getState()
  const unsubscribe = f.runtime.subscribe(listener)
  for (let count = 0; count < 5; count++) {
    const previous = f.store.getState().login
    f.store.notifyDataChanged()
    await until(() => f.store.getState().login !== previous)
  }
  expect(f.runtime.getState()).toBe(before)
  expect(listener).not.toHaveBeenCalled()
  expect(f.locks.request).toHaveBeenCalledTimes(1)
  expect(f.sendRecords()).toHaveLength(1)
  unsubscribe()
})

it('登入紀錄刪除即停止，等停後仍可重新登入送出', async () => {
  f = await fixture()
  f.runtime.start()
  await f.signIn()
  f.store.setCurrentClass(scope)
  await f.waitRead()
  await deleteLocalLogin(f.db)
  f.store.notifyDataChanged()
  await until(() => senderStatus() === 'stopped' && f.runtime.getReadState(scope).status === 'stopped')
  await f.runtime.stopAndWait()
  const requests = f.fetch.mock.calls.length
  await f.clock.advance(90_000)
  expect(f.fetch).toHaveBeenCalledTimes(requests)
  await f.signIn(newToken)
  await until(f.clock.sleeping)
  await f.enqueue()
  await f.clock.advance(3000)
  await f.drained()
  expect(f.sendRecords()).toHaveLength(1)
})

it('停止會等送出中的請求回來且不受資料通知重新啟動', async () => {
  f = await fixture()
  await f.signIn()
  await f.enqueue()
  const response = deferred()
  f.setHandler(request => request.path === routes.submit ? response.promise : f.respond(request))
  f.runtime.start()
  await until(() => f.sendRecords().length === 1)
  const stopped = vi.fn()
  const done = f.runtime.stopAndWait().then(stopped)
  try {
    f.store.notifyDataChanged()
    await flush()
    expect(stopped).not.toHaveBeenCalled()
  } finally {
    response.resolve(authError())
    await done
  }
  await f.clock.advance(9000)
  expect(f.locks.request).toHaveBeenCalledTimes(1)
  expect(f.sendRecords()).toHaveLength(1)
})

it('放棄與主動查詢共用收據套用及結清通知', async () => {
  f = await fixture()
  f.runtime.start()
  await f.signIn()
  await until(f.clock.sleeping)
  const subscriber = vi.fn()
  f.runtime.subscribeSettled(subscriber)
  const cancel = await f.enqueue()
  const version = readVersion()
  await requestCancellation(f.runtime.getCancellationContext(), scope, cancel.op_id)
  await f.drained()
  await until(() => subscriber.mock.calls.length)
  expect(subscriber.mock.calls).toEqual([[{ ...scope, op_id: cancel.op_id, outcome: 'cancelled' }]])
  expect(readVersion()).toBeGreaterThan(version)
  const lookedUp = await f.enqueue()
  await lookupOperations(f.runtime.getRequestContext(), scope, [lookedUp.op_id])
  expect(await f.queue()).toEqual([])
  expect(subscriber).toHaveBeenCalledTimes(2)
  expect(subscriber.mock.calls[1][0]).toMatchObject({ ...scope, op_id: lookedUp.op_id })
  expect(await listConfirmedRows(f.db, scope)).toEqual(expect.arrayContaining([
    expect.objectContaining({ entity: 'submission', key: submissionKey }),
  ]))
})

it('直連失敗後補通行碼會喚醒並更新首次轉送時間', async () => {
  f = await fixture({ gasUrl })
  await f.signIn()
  const operation = await f.enqueue()
  f.setHandler(async request => {
    if (request.via === 'direct') throw new Error('測試斷線')
    if (!request.relay_pass) return relayError('RELAY_FORBIDDEN')
    return relayHttp(f.respond(request))
  })
  f.runtime.start()
  await until(() => senderStatus() === 'waiting_relay_pass')
  await f.runtime.saveRelayPass(relayPass)
  await f.drained()
  expect(f.sendRecords().at(-1)).toMatchObject({ via: 'gas', relay_pass: relayPass,
    body: { ops: [expect.objectContaining({ op_id: operation.op_id })] },
  })
  expect((await getLocalLogin(f.db)).firstRelayedAt).toBe(f.clock.now())
})

it('無鎖也可讀取，重複啟動仍然只讀一次', async () => {
  f = await fixture({ locks: undefined })
  await f.signIn()
  f.store.setCurrentClass(scope)
  f.runtime.start()
  f.runtime.start()
  await f.waitRead()
  expect(f.runtime.getState()).toMatchObject({ status: 'sender_unavailable' })
  expect(f.readRecords()).toHaveLength(1)
  expect(f.sendRecords()).toHaveLength(0)
})

it('狀態、通知與主控台輸出不帶憑證或位址', async () => {
  f = await fixture({ gasUrl })
  await f.signIn()
  await f.runtime.saveRelayPass(relayPass)
  const subscriber = vi.fn()
  const settled = vi.fn()
  f.runtime.subscribe(subscriber)
  f.runtime.subscribeSettled(settled)
  f.runtime.start()
  f.store.setCurrentClass(scope)
  await f.waitRead()
  await requestCancellation(f.runtime.getCancellationContext(), scope, (await f.enqueue()).op_id)
  await until(() => settled.mock.calls.length === 1)
  const output = JSON.stringify([f.runtime.getState(), f.runtime.getReadState(scope),
    subscriber.mock.calls, settled.mock.calls, f.report.mock.calls])
  for (const secret of [token, relayPass, origin, gasUrl]) expect(output).not.toContain(secret)
  const state = f.runtime.getState()
  expect(Object.isFrozen(state)).toBe(true)
  expect(Object.isFrozen(state.sender.classes)).toBe(true)
})

it('設了位址也不送假登入的待送或班級讀取', async () => {
  f = await fixture()
  await saveLocalLogin(f.db, { ...scope, token: 'fake-token-for-local-tests-only' })
  f.store.notifyDataChanged()
  await until(() => f.store.getState().login)
  const operation = await f.enqueue()
  f.store.setCurrentClass(scope)
  f.runtime.start()
  await f.clock.advance(9000)
  expect(f.fetch).not.toHaveBeenCalled()
  expect(f.locks.request).not.toHaveBeenCalled()
  expect(await f.queue()).toEqual([operation])
})
