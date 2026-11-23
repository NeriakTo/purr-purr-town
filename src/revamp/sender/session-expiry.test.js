import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import cancelNew from '../../../docs/revamp/frontend-queue/samples/cancel-new.json'
import { getLocalSessionState } from '../session/session.js'
import { getLocalLogin, listNeedsAttention, listOperations } from '../storage/queue-storage.js'
import { requestCancellation } from './cancellation.js'
import { error, fixture, http, newToken, now, relayPass, scope, signIn, token, until } from './settlement-fixtures.test-helper.js'

let f
let op

beforeEach(async () => {
  f = await fixture()
  const [operation] = await f.create()
  op = operation
})
afterEach(async () => f.close())

const queue = () => listOperations(f.db, scope)
const cancel = () => requestCancellation(f.context, scope, op.op_id)
const auth = error('AUTH_EXPIRED', 401)
const idle = () => until(f.clock.sleeping)

it.each([
  ['提交', '/api/v2/ops'],
  ['放棄', '/api/v2/ops/cancel'],
])('%s收到 AUTH_EXPIRED 時保留原權杖並標記登入', async (label, path) => {
  if (label === '放棄') await cancel()
  f.context.transport.send.mockResolvedValue(auth)
  const sender = f.start()
  await idle()
  expect(f.context.transport.send.mock.calls[0][0].path).toBe(path)
  expect(f.context.markRequiresLogin.mock.calls).toEqual([[token]])
  const local = await getLocalLogin(f.db)
  expect(getLocalSessionState(local, now)).toBe('expired')
  expect(local.token).toBe(token)
  expect((await queue()).map(item => item.op_id)).toEqual([op.op_id])
  expect(sender.getState().status).toBe('waiting_login')
})

it.each([
  ['CLASS_FORBIDDEN', error('CLASS_FORBIDDEN', 403)],
  ['RELAY_FORBIDDEN', { kind: 'gas_error', code: 'RELAY_FORBIDDEN' }],
])('%s 不標記登入', async (_code, response) => {
  f.context.transport.send.mockResolvedValue(response)
  f.start()
  await idle()
  expect(f.context.markRequiresLogin).not.toHaveBeenCalled()
  expect(getLocalSessionState(await getLocalLogin(f.db), now)).toBe('valid')
})

it('收到舊請求的過期結果不影響新登入', async () => {
  f.context.transport.send.mockImplementationOnce(async () => {
    await signIn(f.peer, newToken)
    return auth
  })
  f.start()
  await idle()
  expect(f.context.markRequiresLogin.mock.calls).toEqual([[token]])
  const local = await getLocalLogin(f.db)
  expect(local.token).toBe(newToken)
  expect(getLocalSessionState(local, now)).toBe('valid')
  expect(f.context.transport.send.mock.calls[1][0].token).toBe(newToken)
})

it.each(['同步丟錯', '非同步丟錯', '未注入'])('標記函式%s時照常等待，換權杖可重送', async kind => {
  const fail = () => { throw new Error(token + relayPass) }
  const markRequiresLogin = kind === '未注入' ? undefined
    : kind === '同步丟錯' ? vi.fn(fail) : vi.fn(async () => fail())
  f.context.transport.send.mockResolvedValueOnce(auth)
  const sender = f.start({ markRequiresLogin })
  await idle()
  expect(sender.getState().status).toBe('waiting_login')
  expect(getLocalSessionState(await getLocalLogin(f.db), now)).toBe('valid')
  await signIn(f.peer, newToken)
  sender.wake()
  await until(() => f.context.transport.send.mock.calls.length === 2)
  expect(f.context.transport.send.mock.calls[1][0].token).toBe(newToken)
  const output = JSON.stringify([sender.getState(), f.context.onStateChange.mock.calls, f.context.onReadNeeded.mock.calls])
  expect(output).not.toContain(token)
  expect(output).not.toContain(relayPass)
})

it('迴圈放棄結清後只通知一次且不帶憑證', async () => {
  await cancel()
  f.context.transport.send.mockResolvedValue(http({ ...cancelNew, receipt: { ...cancelNew.receipt, op_id: op.op_id } }))
  const sender = f.start()
  await idle()
  expect(await queue()).toEqual([])
  expect(await listNeedsAttention(f.db, scope)).toEqual([])
  expect(f.context.onSettled.mock.calls).toEqual([[{ ...scope, op_id: op.op_id, outcome: 'cancelled' }]])
  const output = JSON.stringify([sender.getState(), f.context.onStateChange.mock.calls, f.context.onSettled.mock.calls])
  expect(output).not.toContain(token)
  expect(output).not.toContain(relayPass)
})
