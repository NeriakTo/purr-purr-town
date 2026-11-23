import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import cancelNew from '../../../docs/revamp/frontend-queue/samples/cancel-new.json'
import cancelOriginal from '../../../docs/revamp/frontend-queue/samples/cancel-original.json'
import submitRejected from '../../../docs/revamp/frontend-queue/samples/submit-rejected.json'
import { acknowledgeAttention } from '../attention/attention.js'
import { getLocalSessionState } from '../session/session.js'
import {
  deleteNeedsAttention, getClassState, getLocalLogin, listNeedsAttention, listOperations, removeOperation, saveClassState,
} from '../storage/queue-storage.js'
import { retryAttentionCancellation } from './attention-cancellation.js'
import { error, fixture, http, lost, newToken, now, relayPass, scope, signIn, token } from './settlement-fixtures.test-helper.js'

let f
let op
let before

const records = () => listNeedsAttention(f.db, scope)
const retry = () => retryAttentionCancellation(f.context, scope, op.op_id)
const cancelled = () => cancel(cancelNew.receipt)
const cancel = receipt => http({ ...cancelNew, receipt: { ...receipt, op_id: op.op_id } })
async function seed(reason = 'CANCEL_CLASS_FORBIDDEN', cancelSource = 'teacher') {
  const [operation] = await f.create()
  op = operation
  await removeOperation(f.db, scope, op.op_id, {
    reason, code: 'CLASS_FORBIDDEN', originalCode: 'BAD_ENVELOPE', cancelSource, movedAt: now,
  })
  before = (await records()).find(record => record.op_id === op.op_id)
}

beforeEach(async () => { f = await fixture() })
afterEach(async () => f.close())

it.each(['CANCEL_CLASS_FORBIDDEN', 'CANCEL_REQUEST_REJECTED'])('已移入的 %s 可直接再試放棄', async reason => {
  await seed(reason)
  await saveClassState(f.db, scope, { notCreated: true })
  f.context.transport.send.mockResolvedValue(cancelled())
  expect(await retry()).toMatchObject({ kind: 'settled', outcome: 'cancelled' })
  expect(f.context.transport.send).toHaveBeenCalledWith(expect.objectContaining({
    path: '/api/v2/ops/cancel', token, bodyText: JSON.stringify({ class_id: scope.classId, op_id: op.op_id }),
  }))
  expect(await records()).toEqual([])
  expect(await listOperations(f.db, scope)).toEqual([])
})

it('程式錯誤來源放棄後保留原始錯誤碼', async () => {
  await seed('CANCEL_REQUEST_REJECTED', 'programmer_error')
  f.context.transport.send.mockResolvedValue(cancelled())
  expect(await retry()).toMatchObject({ kind: 'settled', outcome: 'programmer_error' })
  expect(await records()).toEqual([expect.objectContaining({
    reason: 'BAD_ENVELOPE', code: 'BAD_ENVELOPE', programmerError: true, operation: before.operation,
  })])
})

it.each(['committed', 'held'])('再試放棄取得原收據 %s 時留下已定案紀錄與通知', async status => {
  await seed()
  const original = { ...cancelOriginal.receipt, status, op_id: op.op_id }
  if (status === 'held') Object.assign(original, { code: 'HELD_FOR_TEACHER', class_seq: null, committed_at: null, changes: [] })
  f.context.transport.send.mockResolvedValue(cancel(original))
  const result = await retryAttentionCancellation(f.context, { ...scope, token, relayPass }, op.op_id)
  expect(result).toMatchObject({ kind: 'settled', outcome: 'already_settled' })
  expect(await records()).toEqual([expect.objectContaining({
    reason: 'CANCEL_ALREADY_SETTLED', receipt: original, operation: before.operation,
  })])
  if (status === 'committed') {
    expect(f.context.receiptApplier.applyReceipt).toHaveBeenCalledWith(expect.anything(), scope, original)
    expect(f.context.onReadNeeded).toHaveBeenCalledWith({ ...scope, readSinceSeq: 0 })
  } else {
    expect(f.context.onReadNeeded).not.toHaveBeenCalled()
  }
  expect(f.context.onSettled.mock.calls).toEqual([[{ ...scope, op_id: op.op_id, outcome: result.outcome }]])
})

it.each(['STALE_STATE', 'ALREADY_UNDONE', 'CONFIRMATION_NOT_PENDING'])('原收據拒絕 %s 後可以知道了', async code => {
  await seed()
  const rejected = { ...submitRejected.receipts[0], code }
  f.context.transport.send.mockResolvedValue(cancel(rejected))
  expect(await retry()).toMatchObject({ kind: 'settled', outcome: 'rejected' })
  expect(await records()).toEqual([expect.objectContaining({ reason: code, current: rejected.current, operation: before.operation })])
  if (code !== 'STALE_STATE') expect(f.context.onReadNeeded.mock.calls).toEqual([[scope]])
  expect(await acknowledgeAttention(f.context, scope, [op.op_id])).toMatchObject({ kind: 'acknowledged' })
  expect(await records()).toEqual([])
})

it.each(['OP_ID_REUSED', 'INVALID_OP_ID'])('%s 改成程式錯誤紀錄', async code => {
  await seed()
  f.context.transport.send.mockResolvedValue(cancel({ status: 'retry', code }))
  expect(await retry()).toMatchObject({ kind: 'settled', outcome: 'programmer_error' })
  expect(await records()).toEqual([expect.objectContaining({ reason: code, programmerError: true, operation: before.operation })])
})

it.each([
  ['CLASS_FORBIDDEN', error('CLASS_FORBIDDEN', 403)],
  ['BAD_ENVELOPE', error('BAD_ENVELOPE', 400)],
  ['RESPONSE_LOST', lost],
])('再試放棄仍回 %s 時保留整筆紀錄', async (code, response) => {
  await seed(code === 'BAD_ENVELOPE' ? 'CANCEL_REQUEST_REJECTED' : undefined)
  f.context.transport.send.mockResolvedValue(response)
  expect(await retry()).toMatchObject({ kind: 'kept', code })
  expect(await records()).toEqual([before])
  expect(f.context.onSettled).not.toHaveBeenCalled()
})

it('一般紀錄不發放棄請求', async () => {
  await seed('STALE_STATE')
  expect(await retry()).toEqual({ kind: 'not_retryable', reason: 'STALE_STATE' })
  expect(f.context.transport.send).not.toHaveBeenCalled()
})

it('收據套用用同一交易，失敗則回滾且不通知、不洩漏憑證', async () => {
  await seed()
  f.context.transport.send.mockResolvedValue(cancel(cancelOriginal.receipt))
  let inSettlementTransaction
  f.context.receiptApplier.applyReceipt.mockImplementation(async (tx, targetScope, receipt) => {
    inSettlementTransaction = tx.objectStoreNames.contains('needsAttention')
    await tx.objectStore('classState').put({ ...targetScope, appliedSeq: receipt.class_seq })
    throw new Error(token + relayPass)
  })
  expect(await retry()).toEqual({ kind: 'storage_error' })
  expect(inSettlementTransaction).toBe(true)
  expect((await getClassState(f.db, scope)).appliedSeq).toBe(0)
  expect(await records()).toEqual([before])
  expect(f.context.onReadNeeded).not.toHaveBeenCalled()
  expect(f.context.onSettled).not.toHaveBeenCalled()
  expect(f.context.receiptApplier.applyReceipt).toHaveBeenCalledOnce()
})

it('再試放棄晚到時跳過已被另一分頁處置的紀錄', async () => {
  await seed()
  f.context.transport.send.mockImplementationOnce(async () => {
    await deleteNeedsAttention(f.peer, scope, op.op_id)
    return cancelled()
  })
  expect(await retry()).toEqual({ kind: 'not_found' })
  expect(await records()).toEqual([])
  expect(f.context.onSettled).not.toHaveBeenCalled()
})

it('再試放棄前後都核對帳號', async () => {
  await seed()
  f.context.transport.send.mockImplementationOnce(async () => {
    await signIn(f.peer, newToken, '另一測試帳號')
    return cancelled()
  })
  expect(await retry()).toEqual({ kind: 'account_mismatch' })
  expect(await retry()).toEqual({ kind: 'account_mismatch' })
  expect(f.context.transport.send).toHaveBeenCalledOnce()
  expect(await records()).toEqual([before])
})

it('再試放棄的認證錯誤只將原請求權杖交給標記函式', async () => {
  await seed()
  f.context.transport.send.mockResolvedValue(error('AUTH_EXPIRED', 401))
  const result = await retry()
  expect(result).toMatchObject({ kind: 'kept', code: 'AUTH_EXPIRED' })
  expect(f.context.markRequiresLogin.mock.calls).toEqual([[token]])
  expect(getLocalSessionState(await getLocalLogin(f.db), now)).toBe('expired')
  const output = JSON.stringify([result, await records(), f.context.onReadNeeded.mock.calls, f.context.onSettled.mock.calls])
  expect(output).not.toContain(token)
  expect(output).not.toContain(relayPass)
  const markRequiresLogin = vi.fn().mockRejectedValue(new Error(token))
  expect(await retryAttentionCancellation({ ...f.context, markRequiresLogin }, scope, op.op_id)).toEqual(result)
})
