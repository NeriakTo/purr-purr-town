import { EventEmitter } from 'node:events'
import { createServer } from 'node:net'
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from 'vitest'
import { authorizeAgent } from '../../db-v2/test-support/agent.js'
import { addClass } from '../../db-v2/test-support/operations.js'
import { buildConfiguredV2App, registerV2Shutdown } from '../configured-app.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp, startMcpListener } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'

const headers = {
  authorization: 'Bearer ' + 'a'.repeat(64),
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
}
const id = '請求-1'
const rpc = (method, params) => ({ jsonrpc: '2.0', id, method, params })
const tool = (name, args) => rpc('tools/call', { name, arguments: args })
const comments = (args = {}) => tool('get_comments', { class_id: '測試班', semester: '115-1', ...args })
const post = (app, payload, options = {}) => app.inject({ method: 'POST', url: '/mcp', headers, payload, ...options })

function mockPool(
  read = () => { throw new Error('不應查詢讀取工具') },
  token = hash => ({ token_id: hash, class_ids: ['測試班'], needs_touch: false }),
) {
  const pool = new EventEmitter()
  const client = new EventEmitter()
  client.release = vi.fn()
  client.query = vi.fn(async (sql, args) => {
    if (sql.includes('ppt_web_state.mcp_tokens')) {
      const row = await token(args[0])
      return { rows: row ? [row] : [] }
    }
    if (/^(BEGIN|SET LOCAL|COMMIT|ROLLBACK)\b/.test(sql)) return { command: sql }
    return read(sql, args)
  })
  pool.connect = vi.fn(async () => client)
  return { pool, query: client.query }
}

function makeApp(options = {}) {
  const app = buildMcpApp({ pool: mockPool().pool, ...options })
  onTestFinished(() => app.close())
  return app
}

function expectRpcError(response, code, status = 200, errorId = id) {
  expect(response.statusCode).toBe(status)
  expect(response.headers['content-type']).toMatch(/^application\/json\b/)
  expect(response.json()).toEqual({
    jsonrpc: '2.0', id: errorId, error: { code, message: expect.any(String) },
  })
}

function result(response) {
  expect(response.statusCode).toBe(200)
  const { result } = response.json()
  expect(result).toEqual({
    content: [{ type: 'text', text: JSON.stringify(result.structuredContent) }],
    structuredContent: expect.any(Object),
  })
  return result.structuredContent
}

function expectToolError(response, text) {
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({
    jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text }] },
  })
}

test('initialize 支援現行與舊版協商，未知版本回最新版本', async () => {
  const app = makeApp()
  for (const [asked, expected] of [
    ['2025-11-25', '2025-11-25'], ['2025-06-18', '2025-06-18'],
    ['2025-03-26', '2025-03-26'], ['1900-01-01', '2025-11-25'],
  ]) {
    const response = await post(app, rpc('initialize', {
      protocolVersion: asked, capabilities: {}, clientInfo: { name: '假用戶端', version: '1.0' },
    }))
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toMatch(/^application\/json\b/)
    expect(response.json()).toEqual({
      jsonrpc: '2.0', id, result: {
        protocolVersion: expected, capabilities: { tools: {} },
        serverInfo: { name: 'purr-purr-town', version: expect.any(String) },
      },
    })
  }
})

test('後續訊息接受版本標頭或缺省，拒絕不支援的版本', async () => {
  const app = makeApp()
  for (const version of [undefined, '2025-11-25', '2025-06-18', '2025-03-26']) {
    const response = await post(app, rpc('ping'), {
      headers: { ...headers, ...(version && { 'mcp-protocol-version': version }) },
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ jsonrpc: '2.0', id, result: {} })
  }
  expectRpcError(await post(app, rpc('ping'), {
    headers: { ...headers, 'mcp-protocol-version': '2000-01-01' },
  }), -32600, 400)
})

test('通知與用戶端回應回 202 空本文，通知不執行工具', async () => {
  const fixture = mockPool()
  const app = makeApp({ pool: fixture.pool })
  for (const message of [
    { jsonrpc: '2.0', method: 'notifications/initialized', params: { _meta: { extra: 5 } } },
    { jsonrpc: '2.0', method: 'tools/call', params: { name: 'list_classes' } },
    { jsonrpc: '2.0', id: 0, result: {} },
    { jsonrpc: '2.0', id: null, error: { code: -32603, message: '用戶端錯誤' } },
  ]) {
    const response = await post(app, message)
    expect(response.statusCode).toBe(202)
    expect(response.body).toBe('')
  }
  expect(fixture.query.mock.calls.filter(([sql]) => sql.includes('ppt_agent'))).toEqual([])
})

test('只收 JSON POST，GET 與 DELETE 宣告 Allow，拒絕陣列和無效訊息', async () => {
  const app = makeApp()
  for (const method of ['GET', 'DELETE']) {
    const response = await app.inject({ method, url: '/mcp', headers })
    expect(response.statusCode).toBe(405)
    expect(response.headers.allow).toBe('POST')
  }
  for (const invalid of [[rpc('ping')], { jsonrpc: '1.0', method: 'ping' }, { jsonrpc: '2.0' }]) {
    expectRpcError(await post(app, invalid), -32600, 400, null)
  }
  expectRpcError(await post(app, '{'), -32700, 400, null)
  expectRpcError(await post(app, '{}', { headers: { ...headers, 'content-type': 'text/plain' } }), -32600, 415, null)
})

test('只列十七個工具，放行協定擴充欄位並嚴格驗證工具參數', async () => {
  const app = makeApp({ pool: mockPool(() => ({ rows: [] })).pool })
  const list = await post(app, { ...rpc('tools/list', { _meta: {}, future: true }), extension: 7 })
  const tools = list.json().result.tools
  expect(tools.map(({ name }) => name)).toEqual([
    'list_classes', 'get_comments', 'get_students', 'get_rules', 'get_tasks_and_submissions', 'get_agent_batches',
    'get_transactions', 'get_products', 'get_backpacks',
    'get_class_info', 'get_groups', 'get_announcements', 'get_seating',
    'get_jobs', 'get_duties', 'get_settings', 'submit_operations',
  ])
  expect(tools[0].inputSchema).toMatchObject({ type: 'object', additionalProperties: false, properties: {} })
  expect(tools[1].inputSchema).toMatchObject({
    type: 'object', additionalProperties: false, required: ['class_id', 'semester'],
    properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 } },
  })
  expect(result(await post(app, rpc('tools/call', {
    name: 'list_classes', arguments: {}, _meta: { progressToken: 0 }, future: true,
  })))).toEqual({ classes: [] })
  for (const args of [{ _meta: {} }, null]) {
    expectToolError(await post(app, tool('list_classes', args)), '工具參數不合法')
  }
  for (const args of [{ limit: 0 }, { limit: 101 }, { limit: '1' }, { student_id: 3 }, { unknown: true }]) {
    expectToolError(await post(app, comments(args)), '工具參數不合法')
  }
  expectToolError(await post(app, comments({ semester: '115-3' })), '學期格式不合法')
  expectRpcError(await post(app, tool('future-tool')), -32602)
  expectRpcError(await post(app, rpc('future-method')), -32601)
})

test('Origin 在權杖查核前拒絕，缺 Bearer 回 401，本文超過 64 KiB 回 413', async () => {
  const fixture = mockPool()
  const app = makeApp({ pool: fixture.pool })
  const origin = await post(app, rpc('initialize'), { headers: { ...headers, origin: '' } })
  expect(origin.statusCode).toBe(403)
  const missing = await post(app, rpc('initialize'), { headers: { 'content-type': 'application/json' } })
  expect(missing.statusCode).toBe(401)
  expect(missing.headers['www-authenticate']).toBe('Bearer')
  expect(fixture.pool.connect).not.toHaveBeenCalled()

  const targetSize = 64 * 1024
  const padding = targetSize - Buffer.byteLength(JSON.stringify(rpc('ping', { filler: '' })))
  expect((await post(app, rpc('ping', { filler: 'a'.repeat(padding) }))).statusCode).toBe(200)
  expect((await post(app, rpc('ping', { filler: 'a'.repeat(padding + 1) }))).statusCode).toBe(413)
})

test('每個權杖一分鐘內只准 60 次，逾期復原且新權杖另計', async () => {
  const clock = vi.fn(() => 100)
  const app = makeApp({ clock })
  for (let count = 0; count < 60; count++) {
    expect((await post(app, rpc('ping'))).statusCode).toBe(200)
  }
  const limited = await post(app, rpc('ping'))
  expect(limited.statusCode).toBe(429)
  expect(limited.headers['retry-after']).toBe('60')
  expect((await post(app, rpc('ping'), {
    headers: { ...headers, authorization: 'Bearer ' + 'b'.repeat(64) },
  })).statusCode).toBe(200)
  clock.mockReturnValue(60_100)
  expect((await post(app, rpc('ping'))).statusCode).toBe(200)
})

test('未認證失敗共用每分鐘門檻，封鎖時跳過資料庫且時間到恢復', async () => {
  const clock = vi.fn(() => 100)
  const validHash = hashMcpToken(headers.authorization.slice('Bearer '.length))
  const fixture = mockPool(undefined, hash => hash === validHash
    ? { token_id: '有效權杖', class_ids: ['測試班'], needs_touch: false }
    : undefined)
  const app = makeApp({ pool: fixture.pool, clock })
  const send = authorization => post(app, rpc('ping'), {
    headers: { 'content-type': 'application/json', ...(authorization && { authorization }) },
  })
  const wrong = 'Bearer ' + 'b'.repeat(64)
  expect((await send()).statusCode).toBe(401)
  expect((await send('Bearer malformed')).statusCode).toBe(401)
  expect(fixture.query).not.toHaveBeenCalled()
  for (let count = 0; count < 28; count++) {
    expect((await send(wrong)).statusCode).toBe(401)
  }
  expect((await send(headers.authorization)).statusCode).toBe(200)
  expect((await send(wrong)).statusCode).toBe(401)

  const queries = fixture.query.mock.calls.length
  for (const authorization of [wrong, headers.authorization, undefined]) {
    const response = await send(authorization)
    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe('60')
  }
  expect(fixture.query).toHaveBeenCalledTimes(queries)
  expect(fixture.query.mock.calls.map(([sql]) => sql.trim())).toEqual(
    Array.from({ length: 30 }, () => expect.stringMatching(/^SELECT\b/)),
  )
  clock.mockReturnValue(60_000)
  expect((await send(wrong)).statusCode).toBe(401)
  expect(fixture.query).toHaveBeenCalledTimes(queries + 1)
})

test.each([200, 401])('平行查核等候最後的額度，首個查核回 %i', async firstStatus => {
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const queued = Promise.withResolvers()
  const lookup = vi.fn().mockImplementationOnce(() => {
    started.resolve()
    return pending.promise
  })
  const clock = vi.fn(() => 100)
  const fixture = mockPool(undefined, lookup)
  const app = makeApp({ pool: fixture.pool, clock })
  for (let count = 0; count < 30; count++) {
    expect((await post(app, rpc('ping'), { headers: {} })).statusCode).toBe(401)
  }
  const first = post(app, rpc('ping'))
  await started.promise
  clock.mockImplementationOnce(() => {
    queued.resolve()
    return 100
  })
  const second = post(app, rpc('ping'), {
    headers: { ...headers, authorization: 'Bearer ' + 'b'.repeat(64) },
  })
  try {
    await queued.promise
  } finally {
    pending.resolve(firstStatus === 200 ? { token_id: '有效權杖', class_ids: ['測試班'] } : undefined)
  }
  expect((await first).statusCode).toBe(firstStatus)
  expect((await second).statusCode).toBe(firstStatus === 200 ? 401 : 429)
  expect(lookup).toHaveBeenCalledTimes(firstStatus === 200 ? 2 : 1)
})

test('評語大小提早結頁，續頁排序不重不漏，游標不透明且綁班級與學期', async () => {
  const roster = Array.from({ length: 6 }, (_, index) => ({
    student_id: '測試學生-' + (index + 1),
    seat_number: index < 4 ? index + 1 : null,
    observation: '觀'.repeat(17_000),
  }))
  const fixture = mockPool((sql, args) => {
    expect(sql).toContain('ppt_agent.mcp_read_comments')
    const after = args[5] === null ? 0 : roster.findIndex(row => row.student_id === args[5]) + 1
    return { rows: roster.slice(after, after + args[6]) }
  })
  const app = makeApp({ pool: fixture.pool })
  const first = await post(app, comments())
  const firstPage = result(first)
  expect(Buffer.byteLength(first.body)).toBeLessThanOrEqual(256 * 1024)
  expect(firstPage.comments.length).toBeGreaterThan(0)
  expect(firstPage.comments.length).toBeLessThan(roster.length)
  expect(firstPage.next_cursor).toMatch(/^[\w-]+$/)
  expect(Buffer.from(firstPage.next_cursor, 'base64url').toString()).not.toContain('測試學生')
  expectToolError(await post(app, comments({ semester: '114-2', cursor: firstPage.next_cursor })), '續頁游標無效')
  expectToolError(await post(app, comments({ cursor: 'a' + firstPage.next_cursor })), '續頁游標無效')
  expectToolError(await post(app, comments({ class_id: '別班', cursor: firstPage.next_cursor })), '班級不存在或未授權')
  const rows = [...firstPage.comments]
  let { next_cursor: cursor } = firstPage
  for (let index = 0; cursor && index < roster.length; index++) {
    const response = await post(app, comments({ cursor }))
    expect(Buffer.byteLength(response.body)).toBeLessThanOrEqual(256 * 1024)
    const page = result(response)
    rows.push(...page.comments)
    cursor = page.next_cursor
  }
  expect(cursor).toBeNull()
  expect(rows).toEqual(roster)
})

test('評語預設 30 人、上限 100 人，剛好 100 人時不產生空頁', async () => {
  const roster = Array.from({ length: 101 }, (_, index) => ({
    student_id: 'student-' + (index + 1), seat_number: index + 1,
  }))
  const fixture = mockPool((_sql, args) => ({
    rows: roster.slice(args[4] ?? 0, (args[4] ?? 0) + args[6]),
  }))
  const app = makeApp({ pool: fixture.pool })
  expect(result(await post(app, comments())).comments).toEqual(roster.slice(0, 30))
  const first = result(await post(app, comments({ limit: 100 })))
  expect(first.comments).toEqual(roster.slice(0, 100))
  expect(result(await post(app, comments({ cursor: first.next_cursor })))).toEqual({
    comments: roster.slice(100), next_cursor: null,
  })
  roster.pop()
  expect(result(await post(app, comments({ limit: 100 })))).toEqual({ comments: roster, next_cursor: null })
})

test('日誌只留權杖編號、固定方法或工具、結果與耗時', async () => {
  const logger = { info: vi.fn() }
  const fixture = mockPool(() => ({ rows: [{ student_id: '學號記號', observation: '正文記號' }] }))
  const app = makeApp({ logger, pool: fixture.pool })
  expect(result(await post(app, comments({ student_id: '參數記號' })))).toMatchObject({
    comments: [{ observation: '正文記號' }],
  })
  const unknown = await post(app, { ...rpc('未知方法記號'), id: '請求編號記號' })
  expect(unknown.json().error.code).toBe(-32601)
  const token_id = fixture.query.mock.calls.find(([sql]) => sql.includes('mcp_tokens'))[1][0]
  expect(logger.info.mock.calls).toEqual([
    [{ token_id, method: 'get_comments', code: 200, elapsed_ms: expect.any(Number) }],
    [{ token_id, method: 'unknown', code: -32601, elapsed_ms: expect.any(Number) }],
  ])
})

async function freePort() {
  const reservation = createServer()
  await new Promise((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve))
  const { port } = reservation.address()
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
  return port
}

test('設定缺項或不合法時停用 MCP，主服務的 /mcp 保持 404', async () => {
  const port = await freePort()
  const env = { PPT_V2_MCP_HOST: '127.0.0.1', PPT_V2_MCP_PORT: String(port) }
  for (const overrides of [
    { PPT_V2_MCP_HOST: undefined }, { PPT_V2_MCP_PORT: undefined }, { PPT_V2_MCP_HOST: 'bad host' },
    { PPT_V2_MCP_PORT: '65536' }, { PPT_V2_MCP_PORT: '1e3' }, { PPT_V2_PORT: String(port) },
  ]) {
    const { pool } = mockPool()
    const app = buildConfiguredV2App({ pool }, {})
    const info = vi.spyOn(app.log, 'info')
    try {
      await startMcpListener(app, { pool, env: { ...env, ...overrides } })
      expect(info.mock.calls).toEqual([[{ code: 'MCP_DISABLED' }]])
      const base = await app.listen({ host: '127.0.0.1', port: 0 })
      expect((await fetch(base + '/mcp', { method: 'POST' })).status).toBe(404)
      await expect(fetch('http://127.0.0.1:' + port + '/mcp')).rejects.toThrow()
    } finally {
      info.mockRestore()
      await app.close()
    }
  }
})

test('掛上獨立 MCP 監聽後，停止訊號會關閉主服務與 MCP 兩個埠', async () => {
  const { pool } = mockPool()
  const app = buildConfiguredV2App({ pool }, {})
  onTestFinished(() => app.close())
  const port = await freePort()
  const mcpUrl = 'http://127.0.0.1:' + port + '/mcp'
  await startMcpListener(app, {
    pool, env: { PPT_V2_MCP_HOST: '127.0.0.1', PPT_V2_MCP_PORT: String(port) },
  })
  const mainUrl = await app.listen({ host: '127.0.0.1', port: 0 }) + '/mcp'
  const options = { method: 'POST', headers, body: JSON.stringify(rpc('ping')) }
  expect((await fetch(mainUrl, options)).status).toBe(404)
  expect(await (await fetch(mcpUrl, options)).json()).toEqual({ jsonrpc: '2.0', id, result: {} })
  const signals = new EventEmitter()
  registerV2Shutdown(app, signals)
  await signals.listeners('SIGTERM')[0]()
  for (const url of [mainUrl, mcpUrl]) await expect(fetch(url, options)).rejects.toThrow()
})

test('網站主服務的 /mcp 與子路徑對 POST 和允許來源預檢都回 404', async () => {
  const allowed = 'https://mcp-main.example.test'
  const { pool } = mockPool()
  const app = buildConfiguredV2App({ pool, config: { allowedOrigins: [allowed] } }, {})
  onTestFinished(() => app.close())
  for (const url of ['/mcp?probe=main', '/mcp/', '/mcp/foo']) {
    for (const [method, origin] of [['POST', 'https://other.example.test'], ['POST', allowed], ['OPTIONS', allowed]]) {
      const response = await app.inject({
        method, url, headers: { origin, 'access-control-request-method': 'POST' },
      })
      expect(response.statusCode, method + ' ' + url).toBe(404)
    }
  }
  const api = await app.inject({
    method: 'OPTIONS', url: '/api/v2/read/classes',
    headers: { origin: allowed, 'access-control-request-method': 'POST' },
  })
  expect(api.statusCode).toBe(204)
  expect(api.headers['access-control-allow-origin']).toBe(allowed)
  expect(pool.connect).not.toHaveBeenCalled()
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('MCP 與本機合成資料庫', () => {
  let database
  let pool
  let visible
  let unauthorized
  let outsideToken

  beforeAll(async () => {
    database = await openWebTestDatabase()
    pool = database.createWebsitePool()
    visible = await addClass(database.client, { students: ['enrolled', 'enrolled', 'transferred'] })
    unauthorized = await addClass(database.client)
    outsideToken = await addClass(database.client)
    await authorizeAgent(database.client, visible.classId)
    await authorizeAgent(database.client, outsideToken.classId)
    await database.client.query('UPDATE ppt.students SET name = $3 WHERE class_id = $1 AND student_id = $2',
      [visible.classId, visible.studentIds[2], '合成姓名'])
    await database.client.query(
      "INSERT INTO ppt.comments (class_id, student_id, semester, observation) VALUES ($1, $2, '115-1', '合成觀察')",
      [visible.classId, visible.studentIds[2]],
    )
  }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function issue(label) {
    const print = vi.fn()
    await runTokenCommand(pool, ['issue', '--label', label, '--class', visible.classId,
      '--class', unauthorized.classId, '--class', '不存在的合成班'], print)
    return { ...headers, authorization: 'Bearer ' + print.mock.calls[0][0] }
  }

  test('已撤銷、到期、錯權杖連 initialize 都回 401', async () => {
    const app = makeApp({ pool })
    const revocable = await issue('撤銷')
    const expiring = await issue('到期')
    const print = vi.fn()
    await runTokenCommand(pool, ['list'], print)
    const { token_id } = JSON.parse(print.mock.calls[0][0]).find(row => row.label === '撤銷')
    const initialize = rpc('initialize', { protocolVersion: '2025-11-25' })
    expect((await post(app, initialize, { headers: revocable })).statusCode).toBe(200)
    expect((await post(app, initialize, { headers: expiring })).statusCode).toBe(200)
    await runTokenCommand(pool, ['revoke', token_id], print)
    await pool.query("UPDATE ppt_web_state.mcp_tokens SET expires_at = created_at WHERE label = '到期'")
    for (const invalid of [revocable, expiring, headers]) {
      const response = await post(app, initialize, { headers: invalid })
      expect(response.statusCode).toBe(401)
      expect(response.headers['www-authenticate']).toBe('Bearer')
    }
    for (let count = 0; count < 28; count++) {
      expect((await post(app, initialize, { headers: {} })).statusCode).toBe(401)
    }
    expect((await post(app, initialize, { headers: {} })).statusCode).toBe(429)
  })

  test('有效權杖只在末次使用空白或超過 60 秒時更新時間', async () => {
    const app = makeApp({ pool })
    const options = { headers: await issue('節流更新') }
    const readLastUsed = async () => (await pool.query(
      "SELECT last_used_at::text FROM ppt_web_state.mcp_tokens WHERE label = '節流更新'",
    )).rows[0].last_used_at
    const ageLastUsed = async seconds => (await pool.query(
      "UPDATE ppt_web_state.mcp_tokens SET last_used_at = clock_timestamp() - make_interval(secs => $1) WHERE label = '節流更新' RETURNING last_used_at::text",
      [seconds],
    )).rows[0].last_used_at

    expect(await readLastUsed()).toBeNull()
    expect((await post(app, rpc('ping'), options)).statusCode).toBe(200)
    const firstUse = await readLastUsed()
    expect(firstUse).toEqual(expect.any(String))
    expect((await post(app, rpc('ping'), options)).statusCode).toBe(200)
    expect(await readLastUsed()).toBe(firstUse)
    const old = await ageLastUsed(90)
    expect((await post(app, rpc('ping'), options)).statusCode).toBe(200)
    expect(await readLastUsed()).not.toBe(old)
  })

  test('工具以真實 ppt_web 角色走固定函式，跨班拒絕且續頁重新驗權', async () => {
    const app = makeApp({ pool })
    const options = { headers: await issue('可讀') }
    const list = result(await post(app, tool('list_classes'), options))
    expect(list.classes).toEqual([expect.objectContaining({
      class_id: visible.classId, semesters: expect.arrayContaining(['115-1']),
    })])
    const get = (args) => post(app, comments({ class_id: visible.classId, ...args }), options)
    const first = result(await get({ limit: 1 }))
    expect(first.comments).toEqual([expect.objectContaining({
      student_id: visible.studentIds[0], observation: '', comment: '', motto: '', rev: 0,
      locked_comment: false, locked_motto: false,
    })])
    expect(first.next_cursor).toEqual(expect.any(String))
    const transferred = result(await get({ student_id: visible.studentIds[2] }))
    expect(transferred.comments).toEqual([expect.objectContaining({
      name: '合成姓名', enrollment_status: 'transferred', observation: '合成觀察',
    })])
    for (const class_id of [unauthorized.classId, outsideToken.classId, '不存在的合成班']) {
      expectToolError(await get({ class_id }), '班級不存在或未授權')
    }
    await database.client.query(
      "DELETE FROM ppt.class_authorizations WHERE actor_kind = 'agent' AND class_id = $1", [visible.classId],
    )
    expectToolError(await get({ cursor: first.next_cursor }), '班級不存在或未授權')
  })
})
