import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  applyReceiptInTransaction, listConfirmedRows, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES,
} from '../data/confirmed-data.js'
import { createIndexedDbRelayPassStore, login, trackRelaySession } from '../session/session.js'
import { createOperations, getClassState, getLocalLogin, listOperations, openQueueDatabase } from '../storage/queue-storage.js'
import sample from '../../../docs/revamp/frontend-queue/samples/submit-committed.json'
import { createSender } from './sender.js'

const token = 'ab'.repeat(32)
const now = Date.parse('2026-01-02T03:04:05Z')
const loginBody = {
  server_time: new Date(now).toISOString(),
  expires_at: '2026-04-02T03:04:05Z',
  token,
  teacher: { id: '測試帳號', name: '測試顯示名稱' },
  device_marker: 'cd'.repeat(32),
}
const http = (body, via = 'direct') => ({ kind: 'http', via, status: 200, bodyText: JSON.stringify(body) })
let db
let sender

beforeEach(async () => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openQueueDatabase({ factory: new IDBFactory() })
})

afterEach(async () => {
  await sender?.stop()
  db.close()
  vi.unstubAllGlobals()
})

async function sendReceipt({ classSeq = 1, malformed = false, via = 'direct' } = {}) {
  let reachedIdle
  const idle = new Promise(resolve => { reachedIdle = resolve })
  const clock = { now: () => now, setTimeout: reachedIdle, clearTimeout() {} }
  const connection = { send: vi.fn().mockResolvedValueOnce(http(loginBody)) }
  const signedIn = await login({ db, transport: connection, clock }, { name: '測試登入', passcode: '測試用假密碼' })
  expect(signedIn.kind).toBe('success')
  expect((await getLocalLogin(db)).firstRelayedAt).toBeNull()
  const scope = { accountId: signedIn.accountId, classId: '測試班級' }
  const [operation] = await createOperations(db, scope, [{ type: 'demo', payload: {} }])
  const original = sample.receipts[0]
  const changes = [...original.changes]
  if (malformed) changes.push({ ...changes[0], key: '無效的列鍵' })
  const receipt = { ...original, op_id: operation.op_id, class_seq: classSeq, changes }
  connection.send.mockResolvedValueOnce(http({ ...sample, receipts: [receipt], class_seq: classSeq }, via))
  const onReadNeeded = vi.fn()
  sender = createSender({
    db, clock, onReadNeeded,
    locks: { request: async (name, options, callback) => callback({ name }) },
    transport: trackRelaySession({ db, transport: connection, clock }),
    relayPassStore: createIndexedDbRelayPassStore({ db }),
    receiptApplier: {
      stores: RECEIPT_APPLY_STORES,
      applyReceipt: applyReceiptInTransaction,
      observeSubmitSequence: observeSubmitSequenceInTransaction,
    },
  })
  sender.start()
  await idle
  return { scope, operation, receipt, onReadNeeded, sent: connection.send.mock.calls[1]?.[0] }
}

it('真的登入、套用及轉送追蹤可接上送出迴圈', async () => {
  const { scope, receipt, sent } = await sendReceipt({ via: 'gas' })
  expect(sent.token).toBe(token)
  expect(await listOperations(db, scope)).toEqual([])
  const rows = await listConfirmedRows(db, scope)
  for (const { entity, key, rev, value } of receipt.changes) {
    expect(rows).toContainEqual(expect.objectContaining({ entity, key, rev, value }))
  }
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 1, seenSeq: 1 })
  expect((await getLocalLogin(db)).firstRelayedAt).toBe(now)
})

it('收據序號有缺口時通知從目前已套用序號讀取', async () => {
  const { scope, onReadNeeded } = await sendReceipt({ classSeq: 5 })
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 0, seenSeq: 5 })
  expect(onReadNeeded.mock.calls).toEqual([[{ ...scope, readSinceSeq: 0 }]])
})

it('真的收據套用遇到無效列鍵會回滾先前寫入的列並保留項目', async () => {
  const { scope, operation } = await sendReceipt({ malformed: true })
  expect((await listOperations(db, scope)).map(item => item.op_id)).toEqual([operation.op_id])
  expect(await listConfirmedRows(db, scope)).toEqual([])
})
