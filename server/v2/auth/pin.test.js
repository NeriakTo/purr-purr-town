import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { IDBFactory } from 'fake-indexeddb'
import { createPinVerifier, pinState, readPin, verifyPin } from '../../../src/revamp/pin/pin-data.js'
import { login as loginOnDevice, logout, querySession } from '../../../src/revamp/session/session.js'
import { getLocalLogin, openQueueDatabase } from '../../../src/revamp/storage/queue-storage.js'
import { buildV2App } from '../app.js'
import { postAuth } from '../test-support/auth-http.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { createLegacyTeacher } from '../test-support/fixtures.js'

const payload = { salt: 'ab'.repeat(16), hash: 'cd'.repeat(32), iterations: 600000 }

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('老師帳號 PIN', () => {
  let database
  let app
  beforeAll(async () => {
    database = await openWebTestDatabase()
    app = buildV2App({ pool: database.createWebsitePool(), config: { login: { dummyHashCost: 4 } } })
  }, 15000)
  afterAll(async () => {
    await app?.close()
    await database?.close()
  }, 15000)

  test('登入及工作階段回應供前端辨認四種狀態，重設不簽發新權杖', async () => {
    const teacher = await createLegacyTeacher(database.client, { name: '測試01', passcode: '測試帳號密碼' })
    const login = () => postAuth(app, 'login', { body: { name: teacher.name, passcode: teacher.passcode } })
    const first = await login()
    expect(first.statusCode).toBe(200)
    const { token } = first.json()
    const session = () => postAuth(app, 'session', { token })
    expect(first.json().pin).toEqual({ status: 'unset' })
    expect((await session()).json().pin).toEqual({ status: 'unset' })

    const save = (body, auth = token) => postAuth(app, 'pin', { token: auth, body })
    expect((await save(payload, 'a'.repeat(64))).statusCode).toBe(401)
    expect((await save(payload)).statusCode).toBe(200)
    expect((await save(payload)).statusCode).toBe(401)
    expect((await save({ ...payload, passcode: '錯誤密碼' })).statusCode).toBe(401)
    const count = await database.client.query('SELECT max(failures)::int AS count FROM ppt_web_state.login_buckets')
    expect(count.rows[0].count).toBeGreaterThan(0)

    const { parsePin, pinState } = await import('../../../src/revamp/pin/pin-data.js')
    const { pin } = (await login()).json()
    expect(pin).toEqual({ status: 'set', ...payload })
    expect((await session()).json().pin).toEqual(pin)
    expect(pinState(parsePin({}))).toBe('unknown')
    expect(pinState(parsePin(first.json()))).toBe('unset')
    expect(pinState(parsePin({ pin }))).toBe('locked')
    expect(pinState(parsePin({ pin }), true)).toBe('unlocked')

    const next = { ...payload, salt: 'ef'.repeat(16), passcode: teacher.passcode }
    expect((await save({ verify_password: true, passcode: '錯誤密碼' })).statusCode).toBe(401)
    expect((await save({ verify_password: true, passcode: teacher.passcode })).json()).toEqual({ verified: true })
    expect((await session()).json().pin.salt).toBe(payload.salt)
    expect((await save({ ...next, passcode: undefined })).statusCode).toBe(401)
    const reset = await save(next)
    expect(reset.statusCode).toBe(200)
    expect(reset.json()).not.toHaveProperty('token')
    expect((await session()).json().pin.salt).toBe(next.salt)
  })

  test('兩台裝置從真實路由快取同一 PIN，離線驗證且登出撤銷原工作階段', async () => {
    const teacher = await createLegacyTeacher(database.client, { name: '測試02', passcode: '測試帳號密碼' })
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    const secondDb = await openQueueDatabase({ factory: new IDBFactory() })
    const transport = { send: async ({ path, bodyText, token }) => {
      const response = await postAuth(app, path.split('/').at(-1), { token, body: JSON.parse(bodyText) })
      return { kind: 'http', status: response.statusCode, via: 'direct', bodyText: response.body }
    } }
    const device = { db, transport, clock: { now: Date.now } }
    const login = database => loginOnDevice({ ...device, db: database }, { name: teacher.name, passcode: teacher.passcode })
    try {
      expect(pinState(await readPin(db, teacher.id))).toBe('unknown')
      expect((await login(db)).kind).toBe('success')
      expect(pinState(await readPin(db, teacher.id))).toBe('unset')
      const { token } = await getLocalLogin(db)
      const verifier = await createPinVerifier('2468')
      expect((await postAuth(app, 'pin', { token, body: verifier })).statusCode).toBe(200)
      expect((await login(secondDb)).kind).toBe('success')
      expect((await querySession(device)).kind).toBe('success')
      for (const storage of [db, secondDb]) {
        const cached = await readPin(storage, teacher.id)
        expect(cached).toEqual({ status: 'set', ...verifier })
        expect(pinState(cached)).toBe('locked')
        expect(await verifyPin('2468', cached)).toBe(true)
      }
      await logout(device)
      expect(await getLocalLogin(db)).toBeUndefined()
      expect((await postAuth(app, 'session', { token })).statusCode).toBe(401)
      expect(await getLocalLogin(secondDb)).toBeDefined()
    } finally {
      db.close()
      secondDb.close()
    }
  })
})

test('GAS 白名單轉送 PIN 寫入與老師權杖', async () => {
  const source = await readFile(new URL('../../../gas/relay-v2/Code.gs', import.meta.url), 'utf8')
  const backend = 'https://example.invalid'
  const token = 'a'.repeat(64)
  const path = '/api/v2/auth/pin'
  const bodyText = JSON.stringify(payload)
  const requests = []
  const context = {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({ PPT_RELAY_BACKEND_URL: backend, PPT_V2_RELAY_KEY: '測試轉送' })[key],
    }) },
    UrlFetchApp: { fetch: (...args) => {
      requests.push(args)
      return { getResponseCode: () => 200, getContentText: () => '{}' }
    } },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: output => ({ setMimeType: () => output }) },
  }
  runInNewContext(source, context)
  const result = context.doPost({ postData: { contents: JSON.stringify({ v: 1, path, token, body_text: bodyText }) } })
  expect(JSON.parse(result)).toEqual({ v: 1, via: 'gas', http_status: 200, body_text: '{}' })
  expect(requests).toEqual([[backend + path, expect.objectContaining({
    method: 'post', payload: bodyText, headers: { Authorization: 'Bearer ' + token, 'x-ppt-relay-key': '測試轉送' },
  })]])
})
