import { IDBFactory } from 'fake-indexeddb'
import { expect, it } from 'vitest'
import { PIN_SETTING } from '../pin/pin-data.js'
import {
  deleteLocalLogin, getAccountSetting, getDeviceSetting, getLocalLogin, openQueueDatabase, saveLocalLogin,
} from '../storage/queue-storage.js'
import { createTransport, createMemoryRelayPassStore } from '../net/transport.js'
import { login } from './session.js'

const teacher = { id: 'test-account-01', name: '測試01' }
const now = Date.parse('2026-12-02T00:00:00Z')
const expires = new Date(now + 1000).toISOString()
const previous = { accountId: teacher.id, teacherName: teacher.name, token: 'a'.repeat(64), loggedInAt: now - 1000 }
const success = {
  teacher, token: 'b'.repeat(64), device_marker: 'd'.repeat(64), expires_at: expires, server_time: expires,
  pin: { status: 'unset' },
}
const credentials = { name: teacher.name, passcode: '測試01' }
const clock = { now: () => now, setTimeout, clearTimeout }

it.each(['cancel', 'logout', 'renewed', 'wrong-account', 'initial-race'])(
  '延遲登入失效時，不寫入登入、裝置標記與 PIN（%s）', async scenario => {
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    try {
      const initial = scenario === 'initial-race' ? undefined : previous
      if (initial) await saveLocalLogin(db, initial)
      const started = Promise.withResolvers()
      const reply = Promise.withResolvers()
      const controller = new AbortController()
      const request = login({
        db, clock, transport: { send: () => { started.resolve(); return reply.promise } },
      }, credentials, { expectedLogin: initial ?? null, signal: controller.signal })

      await started.promise
      let current = initial
      if (scenario === 'cancel') controller.abort()
      if (scenario === 'logout') {
        current = undefined
        await deleteLocalLogin(db)
      }
      if (scenario === 'renewed' || scenario === 'initial-race') {
        current = { ...previous, token: 'c'.repeat(64) }
        await saveLocalLogin(db, current)
      }

      const body = scenario === 'wrong-account'
        ? { ...success, teacher: { id: 'test-account-02', name: '測試02' } } : success
      reply.resolve({ kind: 'http', status: 200, via: 'direct', bodyText: JSON.stringify(body) })
      const kind = scenario === 'wrong-account' ? 'account_mismatch' : 'stale_session'
      expect(await request).toEqual({ kind })
      expect(await getLocalLogin(db)).toEqual(current)
      expect(await getDeviceSetting(db, 'device_marker:' + teacher.name)).toBeUndefined()
      expect(await getAccountSetting(db, body.teacher.id, PIN_SETTING)).toBeUndefined()
    } finally {
      db.close()
    }
  },
)

it('直連失敗時沿同一傳輸走備援，保留未啟用通行碼及區分通行碼錯誤', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    const envelopes = []
    let forbidden = true
    const transport = createTransport({
      backendOrigin: 'http://127.0.0.1', gasUrl: 'https://127.0.0.1/relay', clock,
      relayPassStore: createMemoryRelayPassStore(),
      async fetch(url, options) {
        if (new URL(url).protocol === 'http:') throw new Error('測試01')
        envelopes.push(JSON.parse(options.body))
        const result = forbidden
          ? { v: 1, http_status: 0, gas_error: 'RELAY_FORBIDDEN' }
          : { v: 1, http_status: 200, body_text: JSON.stringify(success) }
        return new Response(JSON.stringify(result), { status: 200 })
      },
    })
    expect(await login({ db, transport, clock }, credentials)).toEqual({ kind: 'relay_pass_required' })
    expect(await getLocalLogin(db)).toBeUndefined()
    forbidden = false
    expect(await login({ db, transport, clock }, credentials)).toMatchObject({ kind: 'success' })
    expect(envelopes).toHaveLength(2)
    expect(envelopes.every(item => !Object.hasOwn(item, 'relay_pass'))).toBe(true)
    expect(await getLocalLogin(db)).toMatchObject({ loginVia: 'gas', firstRelayedAt: now })
  } finally {
    db.close()
  }
})
