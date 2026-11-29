import { afterEach, expect, it } from 'vitest'
import {
  fixture, flush, http, routes, scope,
} from './sync-runtime.test-helper.js'
import {
  createOperations, listNeedsAttention, updateOperation,
} from '../storage/queue-storage.js'
import { moveForbiddenCancellation } from '../sender/cancellation.js'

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
  await updateOperation(f.db, scope, limited.op_id, { lastCode: 'RATE_LIMITED', nextAttemptAt: retryAt })
  f.setHandler(request => request.path === path
    ? http({ error: { code: 'SERVER_BUSY' } }, 503) : f.respond(request))
  f.store.setCurrentClass(scope)
  f.runtime.start()
  await f.waitRead()
  await flush()
  expect(f.requests.filter(request => request.path === path)).toHaveLength(0)
  onlineEvents.dispatchEvent(new Event('online'))
  await flush()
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
