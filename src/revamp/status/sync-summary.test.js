import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { error, fixture, scope, until } from '../sender/settlement-fixtures.test-helper.js'
import {
  createOperations, listOperations, openQueueDatabase, saveLocalLogin, saveNeedsAttention, updateOperation,
} from '../storage/queue-storage.js'
import { EMPTY_SYNC_SUMMARY, readSyncSummary, summarizeSync } from './sync-summary.js'
import { syncKind } from './sync-rules.js'

const NOW = Date.UTC(2026, 10, 23, 1, 0)
const ACCOUNT = 'account-a'
const CLASS_A = { accountId: ACCOUNT, classId: 'class-a' }
const CLASS_B = { accountId: ACCOUNT, classId: 'class-b' }

function login(expiresAt) {
  return {
    accountId: ACCOUNT, teacherName: '測試老師', token: 'fake-token-for-tests', expiresAt,
    loginVia: 'direct', firstRelayedAt: null, requiresLogin: false, loggedInAt: NOW - 60_000,
  }
}

async function addOperations(db, scope, createdTimes) {
  const saved = []
  for (const createdAt of createdTimes) {
    const [operation] = await createOperations(db, scope, [{ type: '測試操作', payload: {} }], { now: () => createdAt })
    saved.push(operation)
  }
  return saved
}

describe('同步摘要', () => {
  it('形狀是 offline、login、pause、stuck、wait、issues、q、oldestCreatedAt，預設全部沒事', () => {
    expect(EMPTY_SYNC_SUMMARY).toEqual({
      offline: false, login: false, pause: false, stuck: 0, wait: 0, issues: 0, q: 0, oldestCreatedAt: null,
    })
  })

  it('由存放層算目前這個班：待送 3（1 筆暫停）、需要處理 2、登入到期，另一個班的 4 筆不算', async () => {
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    await saveLocalLogin(db, login(new Date(NOW + 3_600_000).toISOString()))
    const own = await addOperations(db, CLASS_A, [NOW - 3_000, NOW - 9_000, NOW - 5_000])
    const other = await addOperations(db, CLASS_B, [NOW - 99_000, NOW - 98_000, NOW - 97_000, NOW - 96_000])
    await updateOperation(db, CLASS_A, own[1].op_id, { status: 'paused' })
    await saveNeedsAttention(db, CLASS_A, own[0], { reason: 'rejected' })
    await saveNeedsAttention(db, CLASS_A, own[2], { reason: 'rejected' })
    await saveNeedsAttention(db, CLASS_B, other[0], { reason: 'rejected' })
    // 登入紀錄改成已到期（建立待送之後才改，建立時存放層只檢查有沒有登入）。
    await saveLocalLogin(db, login(new Date(NOW - 1).toISOString()))
    expect(await listOperations(db, CLASS_B)).toHaveLength(4)

    expect(await readSyncSummary(db, CLASS_A, { now: NOW })).toEqual({
      offline: false, login: true, pause: true, stuck: 0, wait: 0, issues: 2, q: 3, oldestCreatedAt: NOW - 9_000, checkedAt: NOW,
    })
  })

  it('離線、卡住筆數、後面在等的筆數由注入的值補上', async () => {
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    await saveLocalLogin(db, login(new Date(NOW + 3_600_000).toISOString()))
    expect(await readSyncSummary(db, CLASS_A, { now: NOW, offline: true, stuck: 1, wait: 2 })).toEqual({
      ...EMPTY_SYNC_SUMMARY, offline: true, stuck: 1, wait: 2, checkedAt: NOW,
    })
  })

  it('純函式：沒有登入紀錄或登入有效都不算登入到期，需要處理先數筆數', () => {
    const operations = [{ status: 'queued', createdAt: 5 }, { status: 'sending', createdAt: 2 }]
    const base = { operations, needsAttention: [{}, {}, {}], now: 10 }
    expect(summarizeSync({ ...base, sessionState: 'no_login' })).toMatchObject({ login: false, q: 2, issues: 3, oldestCreatedAt: 2 })
    expect(summarizeSync({ ...base, sessionState: 'valid' }).login).toBe(false)
    expect(summarizeSync({ ...base, sessionState: 'expired' }).login).toBe(true)
    expect(summarizeSync({ operations: [], needsAttention: [], sessionState: 'valid', now: 10 }))
      .toEqual({ ...EMPTY_SYNC_SUMMARY, checkedAt: 10 })
  })
})

describe('從本機待送清單推算摘要', () => {
  const summary = (head, tail = [{ status: 'queued' }, { status: 'queued' }], injected = {}) => summarizeSync({
    operations: [head, ...tail].map((operation, index) => ({ client_seq: index + 1, createdAt: NOW, ...operation })),
    needsAttention: [], sessionState: 'valid', now: NOW, ...injected,
  })

  it.each([
    ['暫停', { status: 'paused' }],
    ['待送退避', { status: 'queued', nextAttemptAt: NOW + 1 }],
    ['等登入', { status: 'queued', lastCode: 'AUTH_REQUIRED' }],
    ['等新權杖', { status: 'queued', lastCode: 'AUTH_EXPIRED' }],
    ['失去班級權限', { status: 'queued', lastCode: 'CLASS_FORBIDDEN' }],
    ['等轉送通行碼', { status: 'queued', lastCode: 'RELAY_FORBIDDEN' }],
    ['放棄失敗過', { status: 'cancelling', cancelCode: 'CLASS_FORBIDDEN' }],
  ])('首筆%s時顯示卡住 1 和其餘等候筆數', (_label, head) => {
    expect(summary(head)).toMatchObject({ stuck: 1, wait: 2 })
  })

  it.each([
    ['新待送', { status: 'queued' }],
    ['送出中', { status: 'sending' }],
    ['剛要求放棄', { status: 'cancelling' }],
    ['退避到期', { status: 'queued', nextAttemptAt: NOW }],
  ])('首筆%s與後面暫停都不算首筆卡住', (_label, head) => {
    expect(summary(head, [{ status: 'paused' }])).toMatchObject({ stuck: 0, wait: 0, offline: false })
  })

  it('依排序號找首筆，建立時間仍獨立取最早', () => {
    const operations = [
      { status: 'paused', createdAt: 1, client_seq: 2 },
      { status: 'queued', createdAt: 2, client_seq: 1 },
    ]
    expect(summarizeSync({ operations, needsAttention: [], sessionState: 'valid', now: NOW }))
      .toMatchObject({ oldestCreatedAt: 1, stuck: 0, wait: 0 })
  })

  it('只從退避中的首筆回應遺失推算離線，放棄看自己的碼', () => {
    const head = { status: 'queued', nextAttemptAt: NOW + 1 }
    expect(summary({ ...head, lastCode: 'RESPONSE_LOST' }).offline).toBe(true)
    expect(summary({ ...head, lastCode: 'INTERNAL_ERROR' }).offline).toBe(false)
    expect(summary({ ...head, status: 'cancelling', lastCode: 'RESPONSE_LOST', cancelCode: 'INTERNAL_ERROR' }).offline).toBe(false)
    expect(summary({ ...head, status: 'cancelling', lastCode: 'INTERNAL_ERROR', cancelCode: 'RESPONSE_LOST' }).offline).toBe(true)
    expect(summary({ ...head, nextAttemptAt: NOW, lastCode: 'RESPONSE_LOST' }).offline).toBe(false)
  })

  it('離線取任一為真，卡住與後面等候分別取較大值', () => {
    const head = { status: 'queued', nextAttemptAt: NOW + 1, lastCode: 'RESPONSE_LOST' }
    expect(summary(head, [], { stuck: 2, wait: 4 })).toMatchObject({ offline: true, stuck: 2, wait: 4 })
    expect(summary(head, [{ status: 'queued' }], { stuck: 0, wait: 0 })).toMatchObject({ offline: true, stuck: 1, wait: 1 })
    expect(summary({ status: 'queued' }, [], { offline: true })).toMatchObject({ offline: true })
  })

  it('傳入非同步目標描述時改數合併後的則數', async () => {
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    try {
      await saveLocalLogin(db, login(new Date(NOW + 3_600_000).toISOString()))
      const [first, second] = await addOperations(db, CLASS_A, [NOW, NOW + 1])
      await saveNeedsAttention(db, CLASS_A, first, { reason: 'STALE_STATE' })
      await saveNeedsAttention(db, CLASS_A, { ...second, expect: { after_op: first.op_id } }, { reason: 'STALE_STATE' })
      const describeTargets = async () => {
        await new Promise(resolve => setImmediate(resolve))
        return { targets: [] }
      }
      expect((await readSyncSummary(db, CLASS_A, { now: NOW, describeTargets })).issues).toBe(1)
      expect((await readSyncSummary(db, CLASS_A, { now: NOW })).issues).toBe(2)
    } finally {
      db.close()
    }
  })

  it.each([
    ['拒絕', () => Promise.reject(new Error('測試目標描述失敗'))],
    ['含無效列鍵', () => ({ subject: { entity: 'student', key: { student_id: undefined } } })],
  ])('單筆描述%s時，同步摘要仍計入兩筆需要處理', async (_label, describeBroken) => {
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    try {
      await saveLocalLogin(db, login(new Date(NOW + 3_600_000).toISOString()))
      const [first, second] = await addOperations(db, CLASS_A, [NOW, NOW + 1])
      await saveNeedsAttention(db, CLASS_A, first, { reason: 'STALE_STATE' })
      await saveNeedsAttention(db, CLASS_A, { ...second, expect: { after_op: first.op_id } }, { reason: 'STALE_STATE' })
      const describeTargets = op => op.op_id === second.op_id ? describeBroken() : { subject: '測試學生' }
      await expect(readSyncSummary(db, CLASS_A, { now: NOW, describeTargets })).resolves.toMatchObject({ issues: 2 })
    } finally {
      db.close()
    }
  })

  it('送出迴圈連續失敗到暫停，摘要可供頁首判為同步暫停', async () => {
    const f = await fixture()
    try {
      const [head] = await f.create(3)
      await updateOperation(f.db, scope, head.op_id, { sendIndividually: true })
      f.context.transport.send.mockResolvedValue(error('INTERNAL_ERROR', 500))
      f.start({ idlePollMs: 60_000 })
      for (let attempts = 1; attempts <= 5; attempts++) {
        await until(() => f.clock.sleeping() && f.context.transport.send.mock.calls.length === attempts)
        if (attempts < 5) f.clock.advance()
      }
      const result = await readSyncSummary(f.peer, scope, { now: f.clock.now() })
      expect(result).toMatchObject({ pause: true, stuck: 1, wait: 2, q: 3 })
      expect(syncKind(result)).toBe('pause')
    } finally {
      await f.close()
    }
  })
})
