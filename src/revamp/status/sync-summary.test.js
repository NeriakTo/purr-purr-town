import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import {
  createOperations, listOperations, openQueueDatabase, saveLocalLogin, saveNeedsAttention, updateOperation,
} from '../storage/queue-storage.js'
import { EMPTY_SYNC_SUMMARY, readSyncSummary, summarizeSync } from './sync-summary.js'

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
