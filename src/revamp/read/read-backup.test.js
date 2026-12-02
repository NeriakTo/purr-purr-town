import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTransport } from '../net/transport.js'
import { withScopeLogin } from '../session/login-identity.js'
import {
  getClassState, getClassStateInTransaction, requestResult, runStorageTransaction, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { createReadSync } from './read-sync.js'
import { backup, beforeExport, classes, connection, deferred, http, login, now, scope, testDatabase } from './read-fixtures.test-helper.js'

const forbidden = http({ error: { code: 'CLASS_FORBIDDEN' } }, 403)
const expired = http({ error: { code: 'AUTH_EXPIRED' } }, 401)
const current = { ...login, workspaceId: '測試01' }
const originalScope = withScopeLogin({ ...scope, clearGeneration: 1 }, current)
let db
beforeEach(async () => {
  db = await testDatabase()
  await saveLocalLogin(db, current)
  await saveClassState(db, scope, { clearGeneration: 1, listedOnServer: true, appliedSeq: 2, readSyncedSeq: 2 })
})
afterEach(() => { db.close() })

const read = transport => createReadSync({ db, transport, now })
const state = () => getClassState(db, scope)

it('舊設定的原登入綁定擋住同帳新會話發送', async () => {
  await saveLocalLogin(db, { ...current, workspaceId: '測試02' })
  const transport = connection(backup)
  expect(await read(transport).exportClass(originalScope)).toEqual({ kind: 'account_changed' })
  expect(transport.send).not.toHaveBeenCalled()
})

it.each([backup, forbidden, expired])('中止匯出後丟棄晚到回應 %#', async outcome => {
  const old = await state()
  const response = deferred()
  const transport = connection(response.promise)
  const controller = new AbortController()
  const pending = read(transport).exportClass(originalScope, { signal: controller.signal })
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  controller.abort()
  response.resolve(outcome)
  expect(await pending).toEqual({ kind: 'stopped' })
  expect(await state()).toEqual(old)
})

it.each([backup, forbidden, expired])('清除先取得寫入交易時，晚到匯出回應不能改新代次 %#', async outcome => {
  const response = deferred()
  const transport = connection(response.promise)
  const pending = read(transport).exportClass(originalScope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  await runStorageTransaction(db, ['localLogin', 'classState'], 'readwrite', async tx => {
    await getClassStateInTransaction(tx, scope)
    response.resolve(outcome)
    await requestResult(tx.objectStore('classState').put({ ...scope, clearGeneration: 2, clearedLocally: true }))
  })
  expect(await pending).toEqual({ kind: 'stopped' })
  expect(await state()).toEqual({ ...scope, clearGeneration: 2, clearedLocally: true, seenSeq: 0, appliedSeq: 0, notCreated: false })
})

it.each([backup, forbidden])('匯出寫入交易已開始，視窗失效會回滾 %#', async outcome => {
  const controller = new AbortController()
  const before = await state()
  const transaction = db.transaction.bind(db)
  let writes = 0
  db.transaction = (stores, mode, options) => {
    const tx = transaction(stores, mode, options)
    if (mode === 'readwrite') {
      writes++
      const store = tx.objectStore.bind(tx)
      tx.objectStore = name => {
        const table = store(name)
        if (name === 'classState') {
          const put = table.put.bind(table)
          table.put = value => {
            const request = put(value)
            request.addEventListener('success', () => controller.abort(), { once: true })
            return request
          }
        }
        return table
      }
    }
    return tx
  }
  try {
    expect(await read(connection(outcome)).exportClass(originalScope, { signal: controller.signal })).toEqual({ kind: 'stopped' })
    expect(writes).toBe(1)
  } finally {
    db.transaction = transaction
  }
  expect(await state()).toEqual(before)
})

it.each([null, '', undefined])('拒收缺乏有效伺服器時間的備份 %s', async server_time => {
  expect(await read(connection({ ...backup, server_time })).exportClass(originalScope)).toEqual({ kind: 'invalid_response' })
  expect((await state()).last_export_at).toBeUndefined()
})

it('晚到舊清單不倒退伺服器比較時間，本機觀測時間另存', async () => {
  const old = deferred()
  const newer = { ...classes, server_time: '2026-12-03T12:00:00Z' }
  const transport = connection(old.promise, newer)
  const sync = read(transport)
  const first = sync.readClasses(scope.accountId)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  expect(await sync.readClasses(scope.accountId)).toMatchObject({ kind: 'success' })
  old.resolve(beforeExport)
  expect(await first).toMatchObject({ kind: 'success' })
  expect(await state()).toMatchObject({
    classesReadAt: now(), classesServerTime: newer.server_time, last_export_at: newer.classes[0].last_export_at,
  })
})

it('反序的匯出時間與晚到空清單合併，保留既有增量起點', async () => {
  const old = deferred()
  const newer = { ...backup, exported_at: '2026-12-03T12:00:00Z', server_time: '2026-12-03T12:00:00Z' }
  const transport = connection(old.promise, newer, beforeExport)
  const sync = read(transport)
  const first = sync.exportClass(originalScope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  expect(await sync.exportClass(originalScope)).toMatchObject({ kind: 'success', backup: newer })
  old.resolve(backup)
  expect(await first).toMatchObject({ kind: 'success', backup })
  expect(await sync.readClasses(scope.accountId)).toMatchObject({ kind: 'success' })
  expect(await state()).toMatchObject({ last_export_at: newer.exported_at, readSyncedSeq: 2, appliedSeq: 2 })
})

it.each(['有效', '切班', '登出'])('直連標頭遺失改走備援，%s的回應按原請求生命週期結案', async action => {
  const relay = deferred()
  const fetch = vi.fn()
    .mockRejectedValueOnce(new TypeError('直連標頭遺失'))
    .mockReturnValueOnce(relay.promise)
  const transport = createTransport({
    backendOrigin: 'http://127.0.0.1', gasUrl: 'https://127.0.0.1/relay',
    fetch, relayPassStore: { read: async () => '測試通行碼' }, clock: { now, setTimeout, clearTimeout },
  })
  const controller = new AbortController()
  const before = await state()
  const pending = read(transport).exportClass(originalScope, { signal: controller.signal })
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  if (action === '切班') controller.abort()
  if (action === '登出') await saveLocalLogin(db, { ...current, workspaceId: '測試新會話' })
  relay.resolve(new Response(JSON.stringify({ v: 1, http_status: 200, body_text: JSON.stringify(backup) })))
  const result = await pending
  expect(result.kind).toBe({ 有效: 'success', 切班: 'stopped', 登出: 'account_changed' }[action])
  expect(fetch).toHaveBeenCalledTimes(2)
  if (action === '有效') expect((await state()).last_export_at).toBe(backup.exported_at)
  else expect(await state()).toEqual(before)
})
