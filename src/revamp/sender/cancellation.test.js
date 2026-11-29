import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import held from '../../../docs/revamp/frontend-queue/samples/agent-held.json'
import cancelNew from '../../../docs/revamp/frontend-queue/samples/cancel-new.json'
import cancelOriginal from '../../../docs/revamp/frontend-queue/samples/cancel-original.json'
import submitCommitted from '../../../docs/revamp/frontend-queue/samples/submit-committed.json'
import submitRejected from '../../../docs/revamp/frontend-queue/samples/submit-rejected.json'
import {
  createOperations, listNeedsAttention, listOperations, openQueueDatabase, requestResult,
  runStorageTransaction, saveClassState, saveLocalLogin, updateOperation,
} from '../storage/queue-storage.js'
import { CANCEL_ALREADY_SETTLED, CANCEL_CLASS_FORBIDDEN, moveForbiddenCancellation, requestCancellation, retryCancellation } from './cancellation.js'
import { createSender } from './sender.js'
const scope = { accountId: '測試帳號', classId: '測試班級' }
const another = { ...scope, classId: '另一個測試班級' }
const token = 'aa'.repeat(32)
const newToken = 'bb'.repeat(32)
const submitPath = '/api/v2/ops'
const cancelPath = '/api/v2/ops/cancel'
const lost = { kind: 'lost', via: 'direct', reason: 'timeout' }
const http = (body, status = 200) => ({ kind: 'http', status, via: 'direct', bodyText: JSON.stringify(body) })
const forbidden = http({ error: { code: 'CLASS_FORBIDDEN' } }, 403)
const expired = http({ error: { code: 'AUTH_EXPIRED' } }, 401)
const rejectReceipt = id => ({ ...submitRejected.receipts[0], op_id: id })
const cancelResult = (id, receipt = cancelNew.receipt) => http({
  ...cancelNew, receipt: { ...receipt, op_id: id },
})
const submitResult = (...receipts) => http({ ...submitCommitted, receipts })
const committedReceipt = id => ({ ...submitCommitted.receipts[0], op_id: id })
const temporary = (op_id, code) => ({ op_id, status: 'retry', code })

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function fakeLocks() {
  let owner
  const waiting = []
  function grant() {
    if (owner) return
    while (waiting.length) {
      const entry = waiting.shift()
      if (entry.signal.aborted) {
        entry.done.resolve()
        continue
      }
      owner = entry
      Promise.resolve().then(() => entry.callback({})).finally(() => {
        if (owner === entry) owner = undefined
        entry.done.resolve()
        grant()
      })
      return
    }
  }
  return {
    request(name, { signal }, callback) {
      const done = deferred()
      waiting.push({ signal, callback, done })
      grant()
      return done.promise
    },
    disappear() {
      owner = undefined
      grant()
    },
  }
}
function fakeClock() {
  let time = 1000
  const timers = new Map()
  return {
    now: () => time,
    setTimeout(callback, delay) {
      const key = Symbol()
      timers.set(key, { callback, at: time + delay })
      return key
    },
    clearTimeout(key) { timers.delete(key) },
    advance(ms) {
      time += ms
      for (const [key, { at, callback }] of timers) {
        if (at > time) continue
        timers.delete(key)
        callback()
      }
    },
    sleeping: () => timers.size > 0,
  }
}
async function until(check) {
  for (let turn = 0; turn < 1000; turn++) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error('迴圈未到達預期進度')
}
let db
let peer
let locks
let clock
let fixtures

beforeEach(async () => {
  const factory = new IDBFactory()
  db = await openQueueDatabase({ factory })
  peer = await openQueueDatabase({ factory })
  locks = fakeLocks()
  clock = fakeClock()
  fixtures = []
  await saveLocalLogin(db, { accountId: scope.accountId, token })
})
afterEach(async () => {
  const stopping = fixtures.map(({ sender }) => sender.stop())
  for (const { calls } of fixtures) for (const call of calls) call.response.resolve(lost)
  await Promise.all(stopping)
  db.close()
  peer.close()
})
async function add(to = scope) {
  const [operation] = await createOperations(peer, to, [{ type: 'demo', payload: { value: '測試' } }])
  return operation.op_id
}
const queued = (to = scope) => listOperations(peer, to)
const attention = () => listNeedsAttention(peer, scope)
const settled = () => until(clock.sleeping)
const teacherCancel = (id, wake) => requestCancellation({ db: peer, wake }, scope, id)
const retryCancel = (id, wake) => retryCancellation({ db: peer, wake }, scope, id)
const move = (id, wake) => moveForbiddenCancellation({ db: peer, clock, wake }, scope, id)
function start(options = {}) {
  const calls = []
  const receiptApplier = {
    stores: ['confirmedRows'],
    applyReceipt: vi.fn(async () => ({ sequence: 'next' })),
    observeSubmitSequence: vi.fn(async () => {}),
  }
  const onReadNeeded = vi.fn()
  const sender = createSender({
    db, locks, clock, receiptApplier, onReadNeeded,
    relayPassStore: { read: async () => '測試用假通行碼' },
    transport: { send(input) {
      const response = deferred()
      calls.push({ ...input, body: JSON.parse(input.bodyText), response })
      return response.promise
    } },
    ...options,
  })
  sender.start()
  const fixture = { sender, calls, receiptApplier, onReadNeeded, call: index => until(() => calls[index]) }
  fixtures.push(fixture)
  return fixture
}
it.each(['queued', 'paused', 'sending'])('老師放棄 %s 時保留原碼並清除提交的等待', async status => {
  const id = await add()
  await updateOperation(peer, scope, id, { status, lastCode: '原始原因', nextAttemptAt: 300_000 })
  await saveClassState(peer, scope, { notCreated: true })
  const wake = vi.fn()
  expect(await teacherCancel(id, wake)).toEqual({ kind: 'updated' })
  expect(await queued()).toMatchObject([{ status: 'cancelling', lastCode: '原始原因', cancelSource: 'teacher', nextAttemptAt: 0 }])
  expect(wake).toHaveBeenCalledTimes(1)
})
it('重複選放棄維持程式錯誤來源，其他班、缺項或不同帳號回明確結果', async () => {
  const id = await add()
  const otherId = await add(another)
  await updateOperation(peer, scope, id, { status: 'cancelling', cancelSource: 'programmer_error', lastCode: 'BAD_ENVELOPE' })
  const wake = vi.fn()
  expect(await teacherCancel(id, wake)).toEqual({ kind: 'already_cancelling' })
  expect(await teacherCancel(otherId, wake)).toEqual({ kind: 'not_found' })
  expect(await teacherCancel('沒有這筆', wake)).toEqual({ kind: 'not_found' })
  expect(await requestCancellation({ db: peer, wake }, { ...scope, accountId: '另一帳號' }, id))
    .toEqual({ kind: 'account_mismatch' })
  expect(await queued()).toMatchObject([{ cancelSource: 'programmer_error', lastCode: 'BAD_ENVELOPE' }])
  expect(wake).not.toHaveBeenCalled()
})
it('放棄班級首筆時送原編號與權杖，確認放棄後才接著提交下一筆', async () => {
  const id = await add()
  const next = await add()
  await teacherCancel(id)
  const f = start()
  const call = await f.call(0)
  expect(call).toMatchObject({ path: cancelPath, token, body: { class_id: scope.classId, op_id: id } })
  expect(call.bodyText).toBe(JSON.stringify({ class_id: scope.classId, op_id: id }))
  expect(await queued()).toMatchObject([{ op_id: id, cancelAttempts: 1 }, { op_id: next }])
  call.response.resolve(cancelResult(id))
  expect(await f.call(1)).toMatchObject({ path: submitPath, body: { ops: [expect.objectContaining({ op_id: next })] } })
  expect(await queued()).toMatchObject([{ op_id: next }])
  expect(await attention()).toEqual([])
})
it('放棄回應遺失時項目保留，退避到期才用同編號重送', async () => {
  const id = await add()
  await teacherCancel(id)
  const f = start()
  const call = await f.call(0)
  call.response.resolve(lost)
  await settled()
  expect(await queued()).toMatchObject([{ op_id: id, status: 'cancelling', cancelCode: 'RESPONSE_LOST' }])
  expect(f.sender.getState().classes).toMatchObject([{
    status: 'waiting_cancel', cancelCode: 'RESPONSE_LOST', nextAttemptAt: clock.now() + 2000, waitingForTeacher: false,
  }])
  expect(f.calls).toHaveLength(1)
  clock.advance(2000)
  expect(await f.call(1)).toMatchObject({ path: cancelPath, body: call.body })
})
it('只有持鎖者送放棄，未持鎖分頁可改待送清單', async () => {
  const held = start()
  await settled()
  const id = await add()
  const follower = start({ db: peer })
  await teacherCancel(id, follower.sender.wake)
  clock.advance(3000)
  expect(await held.call(0)).toMatchObject({ path: cancelPath })
  expect(follower.sender.getState().hasLock).toBe(false)
  expect(follower.calls).toEqual([])
})
it('放棄拿到已成立原收據，套用失敗會回滾且退避，成功後原子結清並通知缺口', async () => {
  const id = await add()
  const receipt = { ...cancelOriginal.receipt, op_id: id }
  const row = { ...scope, entity: '測試資料', entityKey: '{}' }
  const rows = () => runStorageTransaction(peer, 'confirmedRows', 'readonly', tx =>
    requestResult(tx.objectStore('confirmedRows').getAll()))
  await teacherCancel(id)
  const f = start()
  f.receiptApplier.applyReceipt.mockImplementation(async tx => {
    const pending = await requestResult(tx.objectStore('queuedOps').get(id))
    expect(pending.status).toBe('cancelling')
    await requestResult(tx.objectStore('confirmedRows').put(row))
    if (f.receiptApplier.applyReceipt.mock.calls.length === 1) throw new Error('模擬套用失敗')
    return { sequence: 'gap', readSinceSeq: 0 }
  })
  ;(await f.call(0)).response.resolve(cancelResult(id, receipt))
  await settled()
  expect(await queued()).toMatchObject([{ op_id: id, status: 'cancelling', cancelAttempts: 1 }])
  expect(await rows()).toEqual([])
  expect(await attention()).toEqual([])
  expect(f.onReadNeeded).not.toHaveBeenCalled()
  expect(f.sender.getState().classes[0].nextAttemptAt).toBe(clock.now() + 2000)
  clock.advance(1999)
  expect(f.calls).toHaveLength(1)
  clock.advance(1)
  const retried = await f.call(1)
  expect(retried.body.op_id).toBe(id)
  retried.response.resolve(cancelResult(id, receipt))
  await settled()
  expect(await queued()).toEqual([])
  expect(await rows()).toEqual([row])
  expect(f.receiptApplier.applyReceipt).toHaveBeenLastCalledWith(expect.anything(), scope, receipt)
  expect(await attention()).toMatchObject([{ reason: CANCEL_ALREADY_SETTLED, receipt }])
  expect(f.onReadNeeded.mock.calls).toEqual([[{ ...scope, readSinceSeq: 0 }]])
})
it('放棄拿到原拒絕收據時保留拒絕碼與完整操作', async () => {
  const id = await add()
  await teacherCancel(id)
  const f = start()
  const call = await f.call(0)
  const [original] = await queued()
  const receipt = rejectReceipt(id)
  call.response.resolve(cancelResult(id, receipt))
  await settled()
  expect(await queued()).toEqual([])
  expect(await attention()).toMatchObject([{
    reason: receipt.code, code: receipt.code, operation: original, current: receipt.current, receipt,
  }])
})
it('單筆信封錯誤先放棄，成立後依原碼留下程式錯誤紀錄', async () => {
  const id = await add()
  const f = start()
  const submit = await f.call(0)
  submit.response.resolve(submitResult(temporary(id, 'BAD_ENVELOPE')))
  const cancel = await f.call(1)
  expect(cancel).toMatchObject({ path: cancelPath, body: { op_id: id } })
  expect(await queued()).toMatchObject([{
    op_id: id, status: 'cancelling', lastCode: 'BAD_ENVELOPE', cancelSource: 'programmer_error',
  }])
  cancel.response.resolve(cancelResult(id))
  await settled()
  expect(await queued()).toEqual([])
  expect(await attention()).toMatchObject([{ code: 'BAD_ENVELOPE', reason: 'BAD_ENVELOPE', programmerError: true }])
})
it.each(['OP_ID_REUSED', 'INVALID_OP_ID'])('放棄回 %s 時結清並留下程式錯誤紀錄', async code => {
  const id = await add()
  await teacherCancel(id)
  const f = start()
  const call = await f.call(0)
  call.response.resolve(cancelResult(id, temporary(id, code)))
  await settled()
  expect(await queued()).toEqual([])
  expect(await attention()).toMatchObject([{ reason: code, programmerError: true }])
})
it('放棄失權時停在原位，明確重試才再送且不越過首筆', async () => {
  const id = await add()
  const next = await add()
  await teacherCancel(id)
  const f = start()
  const call = await f.call(0)
  call.response.resolve(forbidden)
  await until(() => clock.sleeping() || f.calls.length > 1)
  expect(await queued()).toMatchObject([{ op_id: id, status: 'cancelling' }, { op_id: next, status: 'queued' }])
  expect(f.sender.getState().classes).toMatchObject([{
    status: 'waiting_cancel', cancelCode: 'CLASS_FORBIDDEN', nextAttemptAt: null, waitingForTeacher: true,
  }])
  clock.advance(600_000)
  await settled()
  expect(f.calls).toHaveLength(1)
  expect(await retryCancel(id)).toEqual({ kind: 'updated' })
  clock.advance(3000)
  expect(await f.call(1)).toMatchObject({ path: cancelPath, body: call.body })
})
it('老師可將放棄失權的完整操作移入需要處理，後續項目恢復送出', async () => {
  const id = await add()
  const next = await add()
  expect(await move(id)).toEqual({ kind: 'not_cancelling' })
  await updateOperation(peer, scope, id, { lastCode: '原始原因' })
  await teacherCancel(id)
  expect(await move(id)).toEqual({ kind: 'not_forbidden' })
  expect(await queued()).toMatchObject([{ op_id: id }, { op_id: next }])
  const f = start()
  const call = await f.call(0)
  call.response.resolve(forbidden)
  await settled()
  await saveClassState(peer, scope, { notCreated: true })
  const [original] = await queued()
  expect(await move(id, f.sender.wake)).toEqual({ kind: 'moved' })
  expect(await f.call(1)).toMatchObject({ path: submitPath, body: { ops: [expect.objectContaining({ op_id: next })] } })
  expect(await attention()).toMatchObject([{
    reason: CANCEL_CLASS_FORBIDDEN, code: 'CLASS_FORBIDDEN', originalCode: '原始原因', cancelSource: 'teacher', operation: original,
  }])
})
it('放棄等登入時暫停帳號，喚醒後逐字使用新權杖', async () => {
  const id = await add()
  await teacherCancel(id)
  const f = start()
  const first = await f.call(0)
  expect(first.path).toBe(cancelPath)
  const otherId = await add(another)
  first.response.resolve(expired)
  await settled()
  expect(f.sender.getState()).toMatchObject({ status: 'waiting_login', classes: expect.arrayContaining([
    expect.objectContaining({ classId: scope.classId, status: 'waiting_cancel' }),
    expect.objectContaining({ classId: another.classId, status: 'waiting_login' }),
  ]) })
  clock.advance(600_000)
  await settled()
  expect(f.calls).toHaveLength(1)
  await saveLocalLogin(peer, { accountId: scope.accountId, token: newToken })
  f.sender.wake()
  const afterLogin = await f.call(1)
  if (afterLogin.path === submitPath) afterLogin.response.resolve(submitResult(committedReceipt(otherId)))
  const retried = afterLogin.path === cancelPath ? afterLogin : await f.call(2)
  expect(retried).toMatchObject({ path: cancelPath, token: newToken, body: { op_id: id } })
})
it('更換帳號不會用別人的權杖重送，也不改原帳號的待送項目', async () => {
  const id = await add()
  await teacherCancel(id)
  const f = start()
  const call = await f.call(0)
  call.response.resolve(expired)
  await settled()
  const original = await queued()
  await saveLocalLogin(peer, { accountId: '另一個測試帳號', token: newToken })
  f.sender.wake()
  await settled()
  expect(f.calls).toHaveLength(1)
  expect(await queued()).toEqual(original)
  expect(await retryCancel(id)).toEqual({ kind: 'account_mismatch' })
})
it('持鎖分頁消失時接手者續送同編號，舊回應無法覆蓋新結果', async () => {
  const id = await add()
  await teacherCancel(id)
  const first = start()
  const inFlight = await first.call(0)
  void first.sender.stop()
  locks.disappear()
  const second = start({ db: peer })
  const retried = await second.call(0)
  expect(retried).toMatchObject({ path: cancelPath, body: inFlight.body })
  expect(await queued()).toMatchObject([{ status: 'cancelling', cancelAttempts: 2 }])
  retried.response.resolve(cancelResult(id))
  await settled()
  inFlight.response.resolve(forbidden)
  await first.sender.stop()
  expect(await queued()).toEqual([])
})

it.each(['暫時型', '成立'])('提交還在路上時老師選放棄，提交回應為%s', async kind => {
  const id = await add()
  await updateOperation(peer, scope, id, { lastCode: '原始原因' })
  const f = start()
  const call = await f.call(0)
  await teacherCancel(id, f.sender.wake)
  call.response.resolve(submitResult(kind === '成立' ? committedReceipt(id) : temporary(id, 'SERVER_BUSY')))
  if (kind === '暫時型') {
    expect(await f.call(1)).toMatchObject({ path: cancelPath, body: { op_id: id } })
    expect(await queued()).toMatchObject([{ status: 'cancelling', lastCode: '原始原因' }])
  } else {
    await settled()
    expect(await queued()).toEqual([])
    expect(f.calls).toHaveLength(1)
  }
})

const gasError = code => ({ kind: 'gas_error', via: 'gas', code })
const cancellationRejections = [
  ['HTTP 請求 BAD_ENVELOPE', 'BAD_ENVELOPE', () => http({ error: { code: 'BAD_ENVELOPE' } }, 400)],
  ['GAS BAD_ENVELOPE', 'BAD_ENVELOPE', () => gasError('BAD_ENVELOPE')],
  ['GAS ROUTE_NOT_ALLOWED', 'ROUTE_NOT_ALLOWED', () => gasError('ROUTE_NOT_ALLOWED')],
  ['逐筆 BAD_ENVELOPE', 'BAD_ENVELOPE', id => cancelResult(id, temporary(id, 'BAD_ENVELOPE'))],
]

it.each(cancellationRejections)('放棄收到 %s 時依放棄次數自動退避', async (_, code, response) => {
  const id = await add()
  const next = await add()
  await updateOperation(peer, scope, id, { attempts: 8 })
  await teacherCancel(id)
  const f = start()
  const first = await f.call(0)
  first.response.resolve(response(id))
  await settled()
  expect(await queued()).toMatchObject([
    { op_id: id, status: 'cancelling', cancelCode: code },
    { op_id: next, status: 'queued' },
  ])
  expect((await queued())[0].nextAttemptAt).toBe(clock.now() + 2000)
  clock.advance(1999)
  expect(f.calls).toHaveLength(1)
  clock.advance(1)
  const retried = await f.call(1)
  expect(retried).toMatchObject({ path: cancelPath, body: first.body })
  retried.response.resolve(response(id))
  await settled()
  expect(await queued()).toMatchObject([
    { op_id: id, cancelAttempts: 2, nextAttemptAt: clock.now() + 4000 },
    { op_id: next, status: 'queued' },
  ])
})

it.each(cancellationRejections)('放棄收到 %s 後，退避中可移入需要處理', async (_, code, response) => {
  const id = await add()
  const next = await add()
  await updateOperation(peer, scope, id, { lastCode: '原始原因' })
  await teacherCancel(id)
  const f = start()
  ;(await f.call(0)).response.resolve(response(id))
  await settled()
  const [view] = f.sender.getState().classes
  const [original] = await queued()
  expect(await move(id, f.sender.wake)).toEqual({ kind: 'moved' })
  expect(view).toMatchObject({
    status: 'waiting_cancel', cancelCode: code, nextAttemptAt: clock.now() + 2000,
    waitingForTeacher: false, canMoveToAttention: true,
  })
  expect(await attention()).toMatchObject([{
    reason: 'CANCEL_REQUEST_REJECTED', code, originalCode: '原始原因', cancelSource: 'teacher',
  }])
  expect((await attention())[0].operation).toEqual(original)
  expect(await f.call(1)).toMatchObject({
    path: submitPath, body: { ops: [expect.objectContaining({ op_id: next })] },
  })
})

it.each([
  ['HTTP AUTH_REQUIRED', http({ error: { code: 'AUTH_REQUIRED' } }, 401)],
  ['HTTP AUTH_EXPIRED', expired],
  ['GAS AUTH_REQUIRED', gasError('AUTH_REQUIRED')],
  ['GAS RELAY_FORBIDDEN', gasError('RELAY_FORBIDDEN')],
])('放棄收到 %s 時等待對應憑證更新', async (_, response) => {
  const id = await add()
  let relayPass = '測試用假通行碼'
  const relay = response.code === 'RELAY_FORBIDDEN'
  await teacherCancel(id)
  const f = start({ relayPassStore: { read: async () => relayPass } })
  ;(await f.call(0)).response.resolve(response)
  await settled()
  expect((await queued())[0].nextAttemptAt).toBeNull()
  expect(f.sender.getState().status).toBe(relay ? 'waiting_relay_pass' : 'waiting_login')
  expect(await move(id)).toEqual({ kind: 'not_forbidden' })
  clock.advance(600_000)
  await until(() => clock.sleeping() || f.calls.length > 1)
  expect(f.calls).toHaveLength(1)
  if (relay) relayPass = '另一組測試用假通行碼'
  else await saveLocalLogin(peer, { accountId: scope.accountId, token: newToken })
  clock.advance(3000)
  expect(await f.call(1)).toMatchObject({ path: cancelPath, token: relay ? token : newToken, body: { op_id: id } })
})

it.each([
  ['HTTP CLASS_FORBIDDEN', () => forbidden],
  ['逐筆 CLASS_FORBIDDEN', id => cancelResult(id, temporary(id, 'CLASS_FORBIDDEN'))],
])('放棄收到 %s 時停在原位並提供老師移出', async (_, response) => {
  const id = await add()
  await teacherCancel(id)
  const f = start()
  ;(await f.call(0)).response.resolve(response(id))
  await settled()
  expect(f.sender.getState().classes[0].canMoveToAttention).toBe(true)
  expect(f.sender.getState().classes).toMatchObject([{
    status: 'waiting_cancel', cancelCode: 'CLASS_FORBIDDEN', nextAttemptAt: null,
    waitingForTeacher: true,
  }])
  expect(await move(id, f.sender.wake)).toEqual({ kind: 'moved' })
  expect(await attention()).toMatchObject([{ reason: CANCEL_CLASS_FORBIDDEN, code: 'CLASS_FORBIDDEN' }])
})

it.each([
  ['已成立', committedReceipt, true],
  ['暫緩', id => ({ ...held, op_id: id }), true],
  ['拒絕', rejectReceipt, false],
])('選放棄後晚到的提交收據為%s時，依結果套用並留下紀錄', async (_, makeReceipt, shouldApply) => {
  const id = await add()
  const f = start()
  const submit = await f.call(0)
  expect(submit.path).toBe(submitPath)
  expect(await teacherCancel(id, f.sender.wake)).toEqual({ kind: 'updated' })
  const [original] = await queued()
  const receipt = makeReceipt(id)
  submit.response.resolve(submitResult(receipt))
  await settled()
  expect(await queued()).toEqual([])
  expect(f.calls).toHaveLength(1)
  if (shouldApply) {
    expect(f.receiptApplier.applyReceipt).toHaveBeenCalledTimes(1)
    expect(f.receiptApplier.applyReceipt).toHaveBeenCalledWith(expect.anything(), scope, receipt)
  } else {
    expect(f.receiptApplier.applyReceipt).not.toHaveBeenCalled()
  }
  expect(await attention()).toMatchObject([{
    reason: shouldApply ? CANCEL_ALREADY_SETTLED : receipt.code,
    code: receipt.code, programmerError: false, receipt,
    ...(shouldApply ? {} : { current: receipt.current }),
  }])
  expect((await attention())[0].operation).toEqual(original)
})


it('後端拒收快照時保留操作和快照於需要處理，沒有嘗試拔掉快照再送', async () => {
  const payload = { task_id: '測試作業1', student_id: '測試01', status: 'on_time' }
  const [operation] = await createOperations(peer, scope, [{ type: 'submission.set_status', payload, expect: { rev: 1 } }])
  const { op_id } = operation
  const checkinRound = {
    v: 1, round_id: op_id, task_id: payload.task_id, title: '測試作業1', view_date: '2026-11-22',
    device_created_at: operation.client_time,
    originals: [{ op_id, student_id: payload.student_id, seat: 1, name: '測試01',
      mark: 'on_time', automatic: false, before: 'pending', estimated_deduction: 0 }],
    skipped: [],
  }
  await runStorageTransaction(peer, 'queuedOps', 'readwrite', tx =>
    requestResult(tx.objectStore('queuedOps').put({ ...operation, checkinRound })))
  const f = start()
  const submit = await f.call(0)
  expect(submit).toMatchObject({ path: submitPath, body: { checkin_round: checkinRound } })
  submit.response.resolve(submitResult(temporary(op_id, 'BAD_ENVELOPE')))
  const cancel = await f.call(1)
  expect(cancel).toMatchObject({ path: cancelPath, body: { op_id } })
  cancel.response.resolve(cancelResult(op_id))
  await settled()
  expect(await queued()).toEqual([])
  expect(await attention()).toMatchObject([{
    op_id, reason: 'BAD_ENVELOPE', programmerError: true, operation: { ...operation, status: 'cancelling', checkinRound },
  }])
  expect(f.calls.map(({ path }) => path)).toEqual([submitPath, cancelPath])
})
