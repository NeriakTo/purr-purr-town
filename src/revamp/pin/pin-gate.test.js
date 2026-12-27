import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'
import { createPinVerifier, readPin, savePin, UNSET_PIN } from './pin-data.js'
import { readPinAccess, storeTeacherPin } from './pin-gate.js'

vi.mock('../app/sync-runtime-browser.js', () => ({ getSyncRuntime: () => ({ getTransport: () => ({ send }) }) }))

const send = vi.fn()
const teacher = { id: 'test-account', name: '測試帳號' }
const scope = { accountId: teacher.id }
const remote = { status: 'set', ...await createPinVerifier('1357') }
const http = (status, body) => ({ kind: 'http', status, via: 'direct', bodyText: JSON.stringify(body) })
const denied = http(401, { error: { code: 'LOGIN_FAILED' } })
let db

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString()
  await saveLocalLogin(db, { ...scope, teacherName: teacher.name, token: 'ab'.repeat(32), loggedInAt: Date.now(), expiresAt })
  await savePin(db, teacher.id, UNSET_PIN)
  send.mockReset().mockResolvedValue(http(200, {
    teacher, pin: remote, expires_at: expiresAt, server_time: new Date().toISOString(),
  }))
})

afterEach(() => db.close())

it('同步未設的 PIN 時只確認一次並保存伺服器的設定', async () => {
  const access = await readPinAccess(db, scope, { sync: true })
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/v2/auth/session' }))
  expect(access.state).toBe('locked')
  expect(await readPin(db, teacher.id)).toEqual(remote)
})

it('連線確認丟出例外時沿用本機未設狀態', async () => {
  send.mockRejectedValueOnce(new Error('離線'))
  expect((await readPinAccess(db, scope, { sync: true })).state).toBe('unset')
})

it('本機已設 PIN 時同步也不送請求', async () => {
  await savePin(db, teacher.id, remote)
  expect((await readPinAccess(db, scope, { sync: true })).state).toBe('locked')
  expect(send).not.toHaveBeenCalled()
})

it('本機未設 PIN 且未要求同步時不送請求', async () => {
  expect((await readPinAccess(db, scope)).state).toBe('unset')
  expect(send).not.toHaveBeenCalled()
})

it('初設 PIN 遭拒時回報已設定並更新本機', async () => {
  send.mockResolvedValueOnce(denied)
  expect(await storeTeacherPin(db, scope, '2468', undefined, () => true)).toEqual({ kind: 'already_set' })
  expect(send.mock.calls.map(([request]) => request.path)).toEqual(['/api/v2/auth/pin', '/api/v2/auth/session'])
  expect(await readPin(db, teacher.id)).toEqual(remote)
})

it('帶帳號密碼遭拒時保留登入失敗', async () => {
  send.mockResolvedValueOnce(denied)
  expect(await storeTeacherPin(db, scope, '2468', 'wrong', () => true)).toEqual({ kind: 'login_failed' })
  expect(send).toHaveBeenCalledTimes(1)
})
