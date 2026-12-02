import { setImmediate } from 'node:timers'
import { IDBFactory } from 'fake-indexeddb'
import { expect, vi } from 'vitest'
import {
  applyReceiptInTransaction, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES,
} from '../data/confirmed-data.js'
import { login, markSessionRequiresLogin } from '../session/session.js'
import { createOperations, openQueueDatabase } from '../storage/queue-storage.js'
import { createSender } from './sender.js'

export const now = Date.parse('2026-01-02T03:04:05Z')
export const scope = { accountId: '測試帳號', classId: '測試班級' }
export const token = 'ab'.repeat(32)
export const newToken = 'ef'.repeat(32)
export const relayPass = '測試用假通行碼'
export const lost = { kind: 'lost', reason: 'fetch_failed' }
export const http = (body, status = 200) => ({ kind: 'http', via: 'direct', status, bodyText: JSON.stringify(body) })
export const error = (code, status) => http({ error: { code } }, status)

export async function signIn(db, value = token, accountId = scope.accountId, { expectedLogin } = {}) {
  const result = await login({
    db, clock: { now: () => now },
    transport: { send: async () => http({
      server_time: new Date(now).toISOString(), expires_at: '2026-04-02T03:04:05Z',
      token: value, teacher: { id: accountId, name: '測試顯示名稱' }, device_marker: 'cd'.repeat(32),
    }) },
  }, { name: '測試登入', passcode: '測試用假密碼' }, { expectedLogin })
  expect(result.kind).toBe('success')
}

export async function until(check) {
  for (let turn = 0; turn < 1000; turn++) {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error('迴圈未到預期進度')
}

function fakeClock() {
  let time = now
  let nextId = 0
  const timers = new Map()
  return {
    now: () => time,
    sleeping: () => timers.size > 0,
    setTimeout(callback, delay) {
      const id = ++nextId
      timers.set(id, { callback, at: time + delay })
      return id
    },
    clearTimeout: id => timers.delete(id),
    advance() {
      time = Math.min(...[...timers.values()].map(timer => timer.at))
      for (const [id, timer] of timers) {
        if (timer.at > time) continue
        timers.delete(id)
        timer.callback()
      }
    },
  }
}

export async function fixture() {
  const factory = new IDBFactory()
  const db = await openQueueDatabase({ factory })
  const peer = await openQueueDatabase({ factory })
  await signIn(db)
  const transport = { send: vi.fn().mockResolvedValue(lost) }
  const clock = fakeClock()
  const context = {
    db, transport, clock,
    receiptApplier: {
      stores: RECEIPT_APPLY_STORES,
      applyReceipt: vi.fn(applyReceiptInTransaction),
      observeSubmitSequence: observeSubmitSequenceInTransaction,
    },
    markRequiresLogin: vi.fn(value => markSessionRequiresLogin({ db }, value)),
    onReadNeeded: vi.fn(), onSettled: vi.fn(), onStateChange: vi.fn(),
  }
  let sender
  return {
    db, peer, clock, context,
    create: (count = 1, targetScope = scope) => createOperations(
      db, targetScope, Array.from({ length: count }, () => ({ type: 'demo', payload: {} })), { now: clock.now },
    ),
    start(options = {}) {
      sender = createSender({
        ...context,
        locks: { request: async (name, _options, callback) => callback({ name }) },
        relayPassStore: { read: async () => relayPass },
        ...options,
      })
      sender.start()
      return sender
    },
    async close() {
      await sender?.stop()
      peer.close()
      db.close()
    },
  }
}
