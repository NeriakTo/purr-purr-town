import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import sample from '../../../docs/revamp/frontend-queue/samples/lookup.json'
import committedSample from '../../../docs/revamp/frontend-queue/samples/submit-committed.json'
import { listConfirmedRows } from '../data/confirmed-data.js'
import { getLocalSessionState } from '../session/session.js'
import { getLocalLogin, listNeedsAttention, listOperations, removeOperation, updateOperation } from '../storage/queue-storage.js'
import { lookupOperations } from './lookup.js'
import { error, fixture, http, lost, newToken, now, relayPass, scope, signIn, token, until } from './settlement-fixtures.test-helper.js'

let f
beforeEach(async () => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  f = await fixture()
})
afterEach(async () => {
  await f.close()
  vi.unstubAllGlobals()
})

const queue = () => listOperations(f.db, scope)
const records = () => listNeedsAttention(f.db, scope)
const lookup = (...opIds) => lookupOperations(f.context, scope, opIds)
const response = results => http({ ...sample, results })

it('查詢樣本的四種結果，套用成立、保存拒絕、保留未定案與原種類', async () => {
  const operations = await f.create(4)
  const opIds = operations.map(op => op.op_id)
  const results = sample.results.map((receipt, i) => ({ ...receipt, op_id: opIds[i] }))
  f.context.transport.send.mockResolvedValue(response(results))
  const result = await lookupOperations(f.context, { ...scope, token, relayPass }, opIds)
  expect(result).toEqual({ kind: 'complete', results: [
    { kind: 'settled', op_id: opIds[0], outcome: 'already_settled', code: 'OK', status: 'committed', op_type: 'submission.set_status' },
    { kind: 'settled', op_id: opIds[1], outcome: 'cancelled', code: 'OP_CANCELLED', status: 'cancelled', op_type: null },
    { kind: 'kept', op_id: opIds[2], code: null, status: 'unknown' },
    { kind: 'settled', op_id: opIds[3], outcome: 'rejected', code: 'STALE_STATE', status: 'rejected', op_type: 'submission.set_status' },
  ] })
  expect(f.context.transport.send).toHaveBeenCalledWith(expect.objectContaining({
    path: '/api/v2/ops/lookup', token, bodyText: JSON.stringify({ class_id: scope.classId, op_ids: opIds }),
  }))
  expect(await queue()).toEqual([operations[2]])
  expect(await listConfirmedRows(f.db, scope)).toEqual(expect.arrayContaining(results[0].changes.map(row =>
    expect.objectContaining({ entity: row.entity, key: row.key, rev: row.rev, value: row.value }),
  )))
  expect(await records()).toEqual([expect.objectContaining({ op_id: opIds[3], current: results[3].current })])
  expect(f.context.onSettled.mock.calls).toEqual([0, 1, 3].map(i => [{
    ...scope, op_id: opIds[i], outcome: result.results[i].outcome,
  }]))
  expect(f.context.onReadNeeded.mock.calls).toEqual([[{ ...scope, readSinceSeq: 0 }]])
  const output = JSON.stringify([result, await records(), f.context.onReadNeeded.mock.calls, f.context.onSettled.mock.calls])
  expect(output).not.toContain(token)
  expect(output).not.toContain(relayPass)
})

it('查詢 51 筆分兩次，回應遺失保留全部，略過不存在及其他班的編號', async () => {
  const own = await f.create(51)
  const otherClass = { ...scope, classId: '另一測試班級' }
  const [other] = await f.create(1, otherClass)
  const opIds = own.map(op => op.op_id)
  const result = await lookup(...opIds, other.op_id, '不存在的編號')
  expect(f.context.transport.send.mock.calls.map(([call]) => JSON.parse(call.bodyText).op_ids))
    .toEqual([opIds.slice(0, 50), opIds.slice(50)])
  expect(result.results.slice(0, 51)).toEqual(opIds.map(op_id => ({ op_id, kind: 'kept', code: 'RESPONSE_LOST' })))
  expect(result.results.slice(51)).toEqual([other.op_id, '不存在的編號'].map(op_id => ({ kind: 'not_found', op_id })))
  expect(await queue()).toEqual(own)
})

it('查詢收據順序錯位時兩筆均未定案，原待送資料保留', async () => {
  const operations = await f.create(2)
  const ids = operations.map(op => op.op_id)
  f.context.transport.send.mockResolvedValue(response([
    { ...sample.results[0], op_id: ids[1] },
    { ...sample.results[0], op_id: ids[0] },
  ]))
  expect(await lookup(...ids)).toEqual({
    kind: 'complete',
    results: ids.map(op_id => expect.objectContaining({ op_id, kind: 'undecided' })),
  })
  expect(JSON.parse(f.context.transport.send.mock.calls[0][0].bodyText).op_ids).toEqual(ids)
  expect(await queue()).toEqual(operations)
  expect(f.context.receiptApplier.applyReceipt).not.toHaveBeenCalled()
  expect(f.context.onSettled).not.toHaveBeenCalled()
})

it('查詢第二批送出期間換帳號，保留第一批 50 筆結清結果', async () => {
  const operations = await f.create(51)
  const ids = operations.map(op => op.op_id)
  const firstBatch = ids.slice(0, 50)
  const lastId = ids[50]
  const committed = op_id => ({ ...sample.results[0], op_id })
  f.context.transport.send.mockResolvedValueOnce(response(firstBatch.map(committed)))
    .mockImplementationOnce(async () => {
      await signIn(f.peer, newToken, '另一測試帳號')
      return response([committed(lastId)])
    })
  expect(await lookup(...ids)).toEqual({
    kind: 'account_mismatch',
    results: firstBatch.map(op_id => ({
      op_id, kind: 'settled', outcome: 'already_settled',
      code: 'OK', status: 'committed', op_type: 'submission.set_status',
    })),
  })
  expect(f.context.transport.send.mock.calls.map(([call]) => JSON.parse(call.bodyText).op_ids))
    .toEqual([firstBatch, [lastId]])
  expect(await queue()).toEqual([operations[50]])
  expect(f.context.receiptApplier.applyReceipt.mock.calls.map(([, , receipt]) => receipt.op_id)).toEqual(firstBatch)
  expect(f.context.onSettled.mock.calls.map(([notice]) => notice.op_id)).toEqual(firstBatch)
})

it.each([
  ['查無', ids => response(ids.map(op_id => ({ op_id, status: 'unknown' })))],
  ['回應遺失', () => lost],
  ['格式不明', () => http({ server_time: sample.server_time, results: [] })],
])('%s時待送與暫停的欄位逐一保留', async (label, build) => {
  const operations = await f.create(2)
  const ids = operations.map(op => op.op_id)
  for (const [index, status] of ['queued', 'paused'].entries()) {
    await updateOperation(f.db, scope, ids[index], {
      status, lastCode: 'INTERNAL_ERROR', attempts: 5, consecutiveInternalErrors: 5, nextAttemptAt: now + 2000,
    })
  }
  const before = await queue()
  f.context.transport.send.mockResolvedValue(build(ids))
  const expected = label === '格式不明' ? 'undecided' : 'kept'
  expect((await lookup(...ids)).results.map(item => item.kind)).toEqual([expected, expected])
  expect(await queue()).toEqual(before)
  expect(f.context.onSettled).not.toHaveBeenCalled()
})

it('查到放棄中的已放棄與原成立收據，分別保留程式錯誤與已定案', async () => {
  const [cancelled, committed] = await f.create(2)
  for (const [op, cancelSource] of [[cancelled, 'programmer_error'], [committed, 'teacher']]) {
    await updateOperation(f.db, scope, op.op_id, { status: 'cancelling', cancelSource, lastCode: 'ROUTE_NOT_ALLOWED' })
  }
  f.context.transport.send.mockResolvedValue(response([
    { ...sample.results[1], op_id: cancelled.op_id },
    { ...sample.results[0], op_id: committed.op_id },
  ]))
  expect((await lookup(cancelled.op_id, committed.op_id)).results.map(item => item.outcome))
    .toEqual(['programmer_error', 'already_settled'])
  expect(await queue()).toEqual([])
  expect(await records()).toEqual(expect.arrayContaining([
    expect.objectContaining({ op_id: cancelled.op_id, code: 'ROUTE_NOT_ALLOWED', programmerError: true }),
    expect.objectContaining({ op_id: committed.op_id, reason: 'CANCEL_ALREADY_SETTLED' }),
  ]))
  expect(f.context.receiptApplier.applyReceipt).toHaveBeenCalledOnce()
})

it('查詢結清送出中的項目，送出迴圈的晚回收據跳過已移出的那筆', async () => {
  const [operation] = await f.create()
  let endSubmit
  const submitted = new Promise(resolve => { endSubmit = resolve })
  const original = { ...sample.results[0], op_id: operation.op_id }
  f.context.transport.send.mockImplementation(({ path }) => path === '/api/v2/ops' ? submitted : response([original]))
  f.start()
  try {
    await until(() => f.context.transport.send.mock.calls.length === 1)
    expect((await queue())[0].status).toBe('sending')
    const result = await lookup(operation.op_id)
    expect(result.results[0]).toMatchObject({ kind: 'settled', outcome: 'already_settled' })
  } finally {
    endSubmit(http({ ...committedSample, receipts: [original] }))
  }
  await until(f.clock.sleeping)
  expect(await queue()).toEqual([])
  expect(f.context.receiptApplier.applyReceipt).toHaveBeenCalledOnce()
  expect(f.context.onSettled).toHaveBeenCalledOnce()
})

it('查詢登入失效時只標記送出的權杖，其他帳號的項目不發請求', async () => {
  const [op] = await f.create()
  f.context.transport.send.mockResolvedValue(error('AUTH_EXPIRED', 401))
  expect((await lookup(op.op_id)).results).toEqual([{ kind: 'kept', op_id: op.op_id, code: 'AUTH_EXPIRED' }])
  expect(f.context.markRequiresLogin.mock.calls).toEqual([[token]])
  expect(getLocalSessionState(await getLocalLogin(f.db), now)).toBe('expired')
  await signIn(f.peer, newToken, '另一測試帳號')
  expect(await lookup(op.op_id)).toEqual({ kind: 'account_mismatch', results: [] })
  expect(f.context.transport.send).toHaveBeenCalledOnce()
  expect(await queue()).toEqual([op])
})

it('查詢等回應時換帳號，原收據不落地也不通知', async () => {
  const [op] = await f.create()
  f.context.transport.send.mockImplementationOnce(async () => {
    await signIn(f.peer, newToken, '另一測試帳號')
    return response([{ ...sample.results[0], op_id: op.op_id }])
  })
  expect(await lookup(op.op_id)).toEqual({ kind: 'account_mismatch', results: [] })
  expect(await queue()).toEqual([op])
  expect(f.context.receiptApplier.applyReceipt).not.toHaveBeenCalled()
  expect(f.context.onSettled).not.toHaveBeenCalled()
})

it('查詢寫回失敗時整批回滾且不通知或傳出錯誤內容', async () => {
  const [rejected, committed] = await f.create(2)
  f.context.transport.send.mockResolvedValue(response([
    { ...sample.results[3], op_id: rejected.op_id },
    { ...sample.results[0], op_id: committed.op_id },
  ]))
  f.context.receiptApplier.applyReceipt.mockRejectedValue(new Error(token + relayPass))
  expect(await lookup(rejected.op_id, committed.op_id)).toEqual({ kind: 'storage_error', results: [] })
  expect(await queue()).toEqual([rejected, committed])
  expect(await records()).toEqual([])
  expect(f.context.onReadNeeded).not.toHaveBeenCalled()
  expect(f.context.onSettled).not.toHaveBeenCalled()
})

it('晚到或重複查詢的定案只結清一次，保留伺服器提供的種類', async () => {
  const [op, removedBeforeResponse] = await f.create(2)
  const id = op.op_id
  const original = { ...sample.results[1], op_id: id, op_type: 'demo' }
  const originalRemoved = { ...original, op_id: removedBeforeResponse.op_id }
  f.context.transport.send.mockImplementationOnce(async () => {
    await removeOperation(f.peer, scope, removedBeforeResponse.op_id)
    return response([original, original, originalRemoved])
  })
  const { results } = await lookup(id, id, removedBeforeResponse.op_id)
  expect(results.map(({ kind, op_type }) => [kind, op_type]))
    .toEqual([['settled', 'demo'], ['not_found', 'demo'], ['not_found', 'demo']])
  expect(f.context.onSettled).toHaveBeenCalledOnce()
})

it('標記函式拋出含憑證的錯誤時查詢仍保留原項目', async () => {
  const [op] = await f.create()
  const markRequiresLogin = vi.fn().mockRejectedValue(new Error(token + relayPass))
  f.context.transport.send.mockResolvedValue(error('AUTH_REQUIRED', 401))
  expect(await lookupOperations({ ...f.context, markRequiresLogin }, scope, [op.op_id])).toEqual({
    kind: 'complete', results: [{ op_id: op.op_id, kind: 'kept', code: 'AUTH_REQUIRED' }],
  })
  expect(markRequiresLogin).toHaveBeenCalledWith(token)
  expect(await queue()).toEqual([op])
})
