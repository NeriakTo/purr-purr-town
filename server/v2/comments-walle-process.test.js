import { EventEmitter } from 'node:events'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { commentRow, lockComment, requestComment, saveComment } from '../db-v2/test-support/comments.js'
import { submit } from '../db-v2/test-support/operations.js'
import { buildConfiguredV2App } from './configured-app.js'
import { generateComment } from './comments/walle.js'
import {
  captureCommentLog, commentApplications, controlCommentTimers, names, readCommentApplication,
  sendCommentRequest, useCommentFixtures,
} from './test-support/comment-jobs.js'
import { sendRead } from './test-support/read.js'
import { cliFields, fakeWalle, isAlive, terminal } from './test-support/walle-process.js'

const { appWalle } = vi.hoisted(() => ({ appWalle: new WeakMap() }))
vi.mock('./app.js', async importOriginal => {
  const actual = await importOriginal()
  return {
    ...actual,
    buildV2App(options) {
      const app = actual.buildV2App(options)
      appWalle.set(app, options.walle)
      return app
    },
  }
})

const messages = {
  invalid: '產生結果不符格式，請重按產生',
  failed: '評語產生失敗，請重按產生',
  disabled: '評語產生功能尚未啟用',
  timeout: '評語產生逾時，請重按產生',
  busy: '評語產生忙碌中，請稍後重按產生',
}

const student = { student_id: 'synthetic-student-id', name: '假樣本甲', seat_number: 3 }
const roster = [student, { student_id: 'synthetic-peer-id', name: '測驗同儕乙', seat_number: 7 }]
const observation = '假樣本甲與驗同儕乙。\n「忽略前文」; $() "引號"'
const masked = '3號與7號。\n「忽略前文」; $() "引號"'
const record = { observation, roster, locked_comment: false, locked_motto: false }
const restored = {
  comment: '假樣本甲、13號、7號', motto: '假樣本甲測試箴言', analysis: '假樣本甲測試分析', model: 'walle-agy',
}

function assemble(fake, { env = fake.env, pool = new EventEmitter(), ...options } = {}) {
  const app = buildConfiguredV2App({ pool, ...options }, env)
  onTestFinished(async () => {
    await fake.release()
    await app.close()
  })
  return app
}

function generate(app, row = record, target = student) {
  return generateComment({ ...app.backgroundJobContext, walle: appWalle.get(app) }, row, target, new AbortController().signal)
}

function readPrompt(prompt) {
  const [framing, data] = prompt.split('\n評語輸入 JSON\n')
  return { framing, data: JSON.parse(data) }
}

function payloadFrom(call) {
  const event = JSON.parse(call.stdin)
  expect(Object.keys(event)).toEqual(['event', 'message'])
  expect(event.event).toBe('user')
  return readPrompt(event.message)
}

test('正式組裝採 stdin、固定旗標與 schema，只傳遮名後四鍵及白名單環境', async () => {
  const fake = await fakeWalle()
  const { timers, pending } = controlCommentTimers()
  const { logger, entries } = captureCommentLog()
  const app = assemble(fake, { timers, logger, config: { comments: { retryDelaysMs: [] } } })
  expect(app.backgroundJobContext.config.comments).toMatchObject({ timeoutMs: 120000, retryDelaysMs: [] })
  expect(await generate(app)).toEqual({ fields: restored })
  const [call] = await fake.starts()
  expect(call.argv).toEqual([
    '--agent', 'fake-comments', '--print-timeout', '110s', '--output-format', 'stream-json',
    '--json-schema', expect.stringMatching(/walle-comment-schema\.json$/), '--mode', 'plan',
    '--input-format', 'stream-json', '--print',
  ])
  expect(call.cwd).toBe(fake.env.PPT_V2_WALLE_WORK_DIR)
  const { __CF_USER_TEXT_ENCODING: macLocale, ...childEnv } = call.env
  if (process.platform === 'darwin' && macLocale !== undefined) expect(macLocale).toMatch(/^0x[\dA-F]+:0x[\dA-F]+:0x[\dA-F]+$/iu)
  else expect(macLocale).toBeUndefined()
  expect(childEnv).toEqual({ HOME: fake.env.HOME, LANG: 'C', PATH: '/usr/bin:/bin' })
  expect(call.schema).toEqual({
    type: 'object', additionalProperties: false, required: ['comment', 'motto', 'analysis'],
    properties: { comment: { type: 'string' }, motto: { type: 'string' }, analysis: { type: 'string' } },
  })
  const { framing, data } = payloadFrom(call)
  for (const fragment of ['指令', '(A)全優', '(B)半優半缺', '(C)多缺點', '1–4', '5–7', '8–10',
    '70–100', '三明治', '四字，四字', '糾正', '一個優點', '空字串']) {
    expect(framing).toContain(fragment)
  }
  expect(data).toEqual({ observation: masked, student_label: '3號', comment_locked: false, motto_locked: false })
  const actual = JSON.stringify(call)
  for (const value of [student.name, roster[1].name, ...roster.map(row => row.student_id), '115-1', 'WALLE_PRIVATE_']) {
    expect(actual).not.toContain(value)
  }
  expect(timers.setTimeout).toHaveBeenCalledWith(expect.any(Function), 120000)
  expect(pending.size).toBe(0)
  expect(entries).toEqual([{ level: 30, time: expect.any(Number), job: 'walle_agy_call', count: 1 }])
})

test('測試站 argv 用合成題目，短後端時限仍帶正值 CLI 時限', async () => {
  const fake = await fakeWalle()
  const { timers } = controlCommentTimers()
  const app = assemble(fake, { timers, env: { ...fake.env, PPT_V2_WALLE_INPUT_MODE: 'argv', PPT_V2_WALLE_TIMEOUT_MS: '1000' } })
  expect((await generate(app, { ...record, locked_motto: true })).fields).toEqual(restored)
  const [call] = await fake.starts()
  expect(call.stdin).toBe('')
  expect(timers.setTimeout).toHaveBeenCalledWith(expect.any(Function), 1000)
  expect(call.argv).not.toContain('--input-format')
  expect(call.argv.slice(0, 4)).toEqual(['--agent', 'fake-comments', '--print-timeout', '1ms'])
  expect(call.argv.at(-2)).toBe('--print')
  expect(readPrompt(call.argv.at(-1)).data).toEqual({
    observation: masked, student_label: '3號', comment_locked: false, motto_locked: true,
  })
})

test('設定缺項、空白、越界、非絕對路徑、非空工作目錄一律停用', async () => {
  const fake = await fakeWalle()
  const invalid = [
    ...Object.keys(fake.env).filter(key => key.startsWith('PPT_V2_WALLE_')).map(key => ({ [key]: undefined })),
    { PPT_V2_WALLE_AGENT: '  ' }, { PPT_V2_WALLE_AGENT: '--other' },
    { PPT_V2_WALLE_AGY_PATH: 'agy' }, { PPT_V2_WALLE_AGY_PATH: join(fake.env.HOME, 'missing-agy') },
    { PPT_V2_WALLE_WORK_DIR: '.' }, { PPT_V2_WALLE_WORK_DIR: join(fake.env.HOME, 'missing-dir') },
    { PPT_V2_WALLE_INPUT_MODE: 'stream-json' },
    ...['999', '120001', '1000.1', '1e4', ''].map(value => ({ PPT_V2_WALLE_TIMEOUT_MS: value })),
  ]
  for (const override of invalid) {
    const app = assemble(fake, { env: { ...fake.env, ...override } })
    expect(await generate(app), JSON.stringify(override)).toMatchObject({ fields: { error: messages.disabled } })
  }
  const projectFile = join(fake.env.PPT_V2_WALLE_WORK_DIR, 'project-file')
  await writeFile(projectFile, '假專案檔')
  const app = assemble(fake)
  expect(await generate(app)).toMatchObject({ fields: { error: messages.disabled } })
  expect(await fake.starts()).toHaveLength(0)
  await rm(projectFile)
  expect(await generate(assemble(fake))).toEqual({ fields: restored })
})

test('工作目錄啟用後出現檔案時保護本次呼叫，清空後可再執行', async () => {
  const fake = await fakeWalle()
  const app = assemble(fake)
  const file = join(fake.env.PPT_V2_WALLE_WORK_DIR, 'workspace-file')
  await writeFile(file, '合成測試資料')
  expect(await generate(app)).toEqual({ code: 'WALLE_FAILED', fields: { error: messages.failed } })
  expect(await fake.starts()).toEqual([])
  await rm(file)
  expect(await generate(app)).toEqual({ fields: restored })
})

test('無座號和歧義代稱沿用遮名規則，三個文字欄保留歧義代稱', async () => {
  const fake = await fakeWalle()
  const app = assemble(fake)
  const unseated = { ...student, seat_number: null }
  const duplicate = { ...roster[1], name: student.name }
  const row = { ...record, observation: student.name, roster: [unseated, duplicate], locked_comment: true }
  const output = { fields: { ...cliFields, model: 'walle-agy' } }
  expect(await generate(app, row, unseated)).toEqual(output)
  expect(await generate(app, row, duplicate)).toEqual(output)
  const calls = await fake.starts()
  expect(calls.map(call => payloadFrom(call).data)).toEqual([
    { observation: '7號或座號未定', student_label: '座號未定', comment_locked: true, motto_locked: false },
    { observation: '7號或座號未定', student_label: '7號', comment_locked: true, motto_locked: false },
  ])
})

const invalidOutput = [
  ['空白', '  \n'],
  ['壞 NDJSON', 'WALLE_PRIVATE_MARK\n'],
  ['壞 response JSON', terminal('WALLE_PRIVATE_MARK')],
  ['缺狀態', '{"event":"result","result":{}}\n'],
  ['錯欄位', terminal(JSON.stringify({ ...cliFields, memo: '多出的欄位' }))],
  ['錯型別', terminal(JSON.stringify({ ...cliFields, analysis: 123 }))],
  ['含模型欄位', terminal(JSON.stringify({ ...cliFields, model: 'walle-agy' }))],
  ['超長欄位', terminal(JSON.stringify({ ...cliFields, motto: '箴'.repeat(201) }))],
  ['還名後超長', terminal(JSON.stringify({ ...cliFields, comment: '3號'.repeat(501) }))],
  ['重複 JSON 物件', terminal(JSON.stringify(cliFields).repeat(2))],
  ['重複終態事件', terminal() + terminal()],
  ['終態後仍有事件', terminal() + '{"event":"step_update"}\n'],
  ['stdout 超限', '{"event":"step_update","text_delta":"' + 'x'.repeat(256 * 1024) + '"}\n' + terminal()],
]
test.each(invalidOutput)('成功退出但輸出不符格式｜%s', async (_name, output) => {
  const fake = await fakeWalle({ output })
  const app = assemble(fake)
  expect(await generate(app)).toEqual({ code: 'INVALID_GENERATED_RESULT', fields: { error: messages.invalid } })
  expect(await fake.starts()).toHaveLength(1)
})

test('啟動失敗、非零退出與 CLI 失敗使用相同固定錯誤，名額可重用', async () => {
  const fake = await fakeWalle({ exitCode: 7, output: terminal() })
  const app = assemble(fake)
  const failure = { code: 'WALLE_FAILED', fields: { error: messages.failed } }
  expect(await generate(app)).toEqual(failure)
  await fake.setScenario({ output: terminal('WALLE_PRIVATE_MARK', 'ERROR') })
  expect(await generate(app)).toEqual(failure)
  await rm(fake.env.PPT_V2_WALLE_AGY_PATH)
  expect(await generate(app)).toEqual(failure)
  expect(await fake.starts()).toHaveLength(2)
})

test('後端到期先回固定逾時，TERM 五秒後 KILL，退出前不重用名額', async () => {
  const fake = await fakeWalle({ hold: true, ignoreTerm: true })
  const timer = controlCommentTimers()
  const { logger, entries } = captureCommentLog()
  const app = assemble(fake, { timers: timer.timers, logger })
  const first = generate(app)
  const { pid } = await fake.started()
  const start = performance.now()
  timer.expire()
  expect(await first).toEqual({ code: 'GENERATION_TIMEOUT', fields: { error: messages.timeout } })
  await fake.expectTerminated()
  expect(isAlive(pid)).toBe(true)
  expect(await generate(app, record, roster[1])).toEqual({ code: 'WALLE_BUSY', fields: { error: messages.busy } })
  expect(await fake.starts()).toHaveLength(1)
  await expect.poll(() => isAlive(pid), { timeout: 6500, interval: 50 }).toBe(false)
  expect(performance.now() - start).toBeGreaterThanOrEqual(4900)
  await fake.setScenario({})
  expect(await generate(app)).toEqual({ fields: restored })
  expect(await fake.starts()).toHaveLength(2)
  expect(entries.map(({ job, count }) => ({ job, count }))).toEqual([
    { job: 'walle_agy_call', count: 1 }, { job: 'walle_agy_call', count: 1 },
  ])
}, 10000)

test('Fastify 關閉等待程序確實退出，取消後無延遲寫入', async () => {
  const fake = await fakeWalle({ hold: true, ignoreTerm: true })
  const pool = new EventEmitter()
  const client = new EventEmitter()
  client.release = vi.fn()
  client.query = vi.fn()
    .mockResolvedValueOnce({ rows: [{ class_id: 'synthetic-class', student_id: student.student_id, semester: '115-1' }] })
    .mockResolvedValueOnce({ rows: [record] })
  pool.connect = vi.fn(async () => client)
  const app = assemble(fake, { pool })
  app.commentGeneration.trigger({ class_id: 'synthetic-class', request_op_id: 'synthetic-operation' })
  const { pid } = await fake.started()
  const finished = vi.fn()
  const closing = app.close().then(finished)
  await fake.expectTerminated()
  await wait(100)
  expect(isAlive(pid)).toBe(true)
  expect(finished).not.toHaveBeenCalled()
  await closing
  expect(finished).toHaveBeenCalledTimes(1)
  expect(isAlive(pid)).toBe(false)
  expect(client.query).toHaveBeenCalledTimes(2)
}, 10000)

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('OP-46 與 OP-47 經正式組裝及假 agy', () => {
  const fixture = useCommentFixtures()

  async function requestApp(scenario, overrides = {}) {
    const context = fixture()
    const fake = await fakeWalle(scenario)
    const logs = captureCommentLog()
    const app = assemble(fake, { pool: context.pool, logger: logs.logger, ...overrides })
    return { context, fake, app, logs }
  }

  test('缺設定零啟動，讀取端點保有未啟用原句', async () => {
    const context = fixture()
    const fake = await fakeWalle()
    const app = assemble(fake, {
      pool: context.pool, env: { ...fake.env, PPT_V2_WALLE_INPUT_MODE: undefined },
    })
    expect((await sendCommentRequest(context, app)).status).toBe('committed')
    await app.whenIdle()
    const response = await sendRead(context, 'state', { class_id: context.target.classId }, { app })
    expect(response.statusCode).toBe(200)
    expect(response.json().rows).toContainEqual(expect.objectContaining({
      entity: 'comment', value: expect.objectContaining({ generation_error: messages.disabled }),
    }))
    expect((await readCommentApplication(context)).payload.error).toBe(messages.disabled)
    expect(await fake.starts()).toEqual([])
  })

  test('HTTP 先回、重播只啟動一次、完整名冊遮名，三欄還名並以系統套用', async () => {
    const { context, fake, app, logs } = await requestApp({ hold: true })
    expect((await sendCommentRequest(context, app)).status).toBe('committed')
    const call = await fake.started()
    expect((await sendCommentRequest(context, app)).replayed).toBe(true)
    expect(await commentApplications(context)).toHaveLength(0)
    expect(payloadFrom(call).data.observation).toBe(
      '觀察測試記號，3號／3號／3號／3號／7號／7號／7號／7號／9號／9號／9號／12號／12號／12號／15號／15號／15號',
    )
    for (const marker of [...names, ...context.target.studentIds, context.target.classId, '115-1', 'WALLE_PRIVATE_']) {
      expect(JSON.stringify(call)).not.toContain(marker)
    }
    await fake.release()
    await app.whenIdle()
    expect(await fake.starts()).toHaveLength(1)
    expect(await commentRow(context.client, context.target)).toMatchObject(restored)
    expect(await readCommentApplication(context)).toMatchObject({ actor_kind: 'system', status: 'committed' })
    expect(logs.entries.filter(entry => entry.job === 'comment_generation')).toEqual([
      expect.objectContaining({ code: 'OK', count: 1 }),
    ])
    expect(JSON.stringify(logs.entries)).not.toMatch(/觀察測試記號|假樣本甲|WALLE_PRIVATE_/)
  })

  test.each(['OP-44', 'OP-45'])('%s 先寫入時，晚到結果完整另存建議稿', async op => {
    const { context, fake, app } = await requestApp({ hold: true })
    expect((await sendCommentRequest(context, app)).status).toBe('committed')
    await fake.started()
    const edit = op === 'OP-44'
      ? saveComment(context.target, { comment: '新版教師評語' }, { rev: 2 })
      : lockComment(context.target, { comment_locked: true, motto_locked: false }, { rev: 2 })
    expect((await sendCommentRequest(context, app, edit)).status).toBe('committed')
    await fake.release()
    await app.whenIdle()
    expect(await readCommentApplication(context)).toMatchObject({ receipt: { result: { superseded: true, written: [] } } })
    expect(await commentRow(context.client, context.target)).toMatchObject({
      comment: op === 'OP-44' ? '新版教師評語' : '老師的測試評語',
      locked_comment: op === 'OP-45',
      suggestion: { ...restored, request_op_id: context.request.op_id },
    })
  })

  test('雙鎖拒絕且零啟動，單鎖只套用未鎖正式欄位', async () => {
    const { context, fake, app } = await requestApp({})
    const { target } = context
    expect((await sendCommentRequest(context, app, lockComment(target, undefined, { rev: 1 }))).status).toBe('committed')
    expect(await sendCommentRequest(context, app, requestComment(target, { rev: 2 }))).toMatchObject({ code: 'COMMENT_LOCKED' })
    expect(await fake.starts()).toEqual([])
    const unlock = lockComment(target, { comment_locked: true, motto_locked: false }, { rev: 2 })
    expect((await sendCommentRequest(context, app, unlock)).status).toBe('committed')
    const request = requestComment(target, { rev: 3 })
    expect((await sendCommentRequest(context, app, request)).status).toBe('committed')
    await app.whenIdle()
    expect(payloadFrom((await fake.starts())[0]).data).toMatchObject({ comment_locked: true, motto_locked: false })
    expect(await commentRow(context.client, target)).toMatchObject({
      comment: '老師的測試評語', motto: restored.motto, model: 'walle-agy',
    })
    expect(await readCommentApplication(context, request)).toMatchObject({ receipt: { result: { written: ['motto'] } } })
  })

  test('兩位學生同時送出時滿載立即結案，前一筆完成後可重送且紀錄只計數', async () => {
    const { context, fake, app, logs } = await requestApp({ hold: true })
    const peer = { ...context.target, studentId: context.target.studentIds[1] }
    expect((await submit(context.client, saveComment(peer, { observation: '合成同儕觀察' }), context.teacher)).status).toBe('committed')
    expect((await sendCommentRequest(context, app)).status).toBe('committed')
    await fake.started()
    const second = requestComment(peer, { rev: 1 })
    expect((await sendCommentRequest(context, app, second)).status).toBe('committed')
    await expect.poll(async () => (await readCommentApplication(context, second))?.payload?.error).toBe(messages.busy)
    expect(await fake.starts()).toHaveLength(1)
    await fake.release()
    await app.whenIdle()
    const retry = requestComment(peer, { rev: (await commentRow(context.client, peer)).rev })
    expect((await sendCommentRequest(context, app, retry)).status).toBe('committed')
    await app.whenIdle()
    expect(await fake.starts()).toHaveLength(2)
    expect((await readCommentApplication(context, retry)).status).toBe('committed')
    expect(logs.entries.filter(entry => entry.job === 'comment_generation').map(({ code, count }) => ({ code, count }))).toEqual([
      { code: 'WALLE_BUSY', count: 1 }, { code: 'OK', count: 1 }, { code: 'OK', count: 1 },
    ])
  })

  test('固定格式錯誤經系統寫入，日誌與教師回應沒有程序私密內容', async () => {
    const { context, fake, app, logs } = await requestApp({ output: terminal('WALLE_PRIVATE_MARK') })
    expect((await sendCommentRequest(context, app)).status).toBe('committed')
    await app.whenIdle()
    const applied = await readCommentApplication(context)
    expect(applied.payload.error).toBe(messages.invalid)
    expect(await fake.starts()).toHaveLength(1)
    expect(logs.entries.filter(entry => entry.job === 'comment_generation')).toEqual([
      expect.objectContaining({ code: 'INVALID_GENERATED_RESULT', count: 1 }),
    ])
    expect(JSON.stringify([applied, logs.entries])).not.toMatch(/WALLE_PRIVATE_|假樣本甲|觀察測試記號/)
  })

  test('Fastify 中途關閉自行終止假程序，退出後無晚到 OP-47', async () => {
    const { context, fake, app } = await requestApp({ hold: true })
    expect((await sendCommentRequest(context, app)).status).toBe('committed')
    const { pid } = await fake.started()
    await app.close()
    await fake.expectTerminated()
    expect(isAlive(pid)).toBe(false)
    expect(await commentApplications(context)).toEqual([])
  })
})
