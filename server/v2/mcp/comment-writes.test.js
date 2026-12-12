import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { expectedKeys } from '../../../src/revamp/comments/comment-assessment.test-helper.js'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { withViewRole } from '../../db-v2/test-support/agent-views.js'
import { commentRow } from '../../db-v2/test-support/comments.js'
import { submit } from '../../db-v2/test-support/operations.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { queryAgentBatches } from '../read/agent-batches.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'

const invalidTool = { isError: true, content: [{ type: 'text', text: '工具參數不合法' }] }
const receipt = (op, code = 'OK', class_seq = null) => ({
  op_id: op.op_id, status: code === 'OK' ? 'committed' : 'rejected', code, class_seq, replayed: false,
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('MCP 正式評語與評量', () => {
  let db
  beforeAll(async () => { db = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await db?.close() }, 15000)

  async function fixture(http = false) {
    const { client } = db
    const { classId, studentIds } = await addAgentClass(client, 3)
    await client.query(
      "UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [classId],
    )
    const pool = db.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成權杖', '--class', classId], value => { token = value })
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())
    const origin = http ? await app.listen({ host: '127.0.0.1', port: 0 }) : null
    const key = { student_id: studentIds[0], semester: '115-1' }
    const op = (type, fields, expectRev = 0) => ({
      op_id: randomUUID(), type, payload: { ...key, ...fields },
      expect: typeof expectRev === 'number' ? { rev: expectRev } : expectRev,
    })
    async function call(name, args, bearer = token) {
      const headers = { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' }
      const payload = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name, arguments: { class_id: classId, ...args },
      } }
      const response = origin ? await fetch(origin + '/mcp', { method: 'POST', headers, body: JSON.stringify(payload) })
        : await app.inject({ method: 'POST', url: '/mcp', headers, payload })
      expect(response.status ?? response.statusCode).toBe(200)
      return (await response.json()).result
    }
    async function write(ops, args = {}) {
      const result = await call('submit_operations', { call_id: randomUUID(), ops, ...args })
      expect(result.isError, result.content[0].text).toBeUndefined()
      return result.structuredContent
    }
    async function sql(ops) {
      const { rows: [{ value }] } = await pool.query(
        'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS value',
        [hashMcpToken(token), classId, randomUUID(), JSON.stringify(ops)],
      )
      return value.receipts
    }
    async function stored(ops) {
      const { rows } = await client.query(
        'SELECT op_id, status, code FROM ppt.operations WHERE class_id = $1 AND op_id = ANY($2)',
        [classId, ops.map(({ op_id }) => op_id)],
      )
      return ops.flatMap(({ op_id }) => rows.filter(row => row.op_id === op_id))
    }
    return { client, pool, token, classId, key, studentIds, op, call, write, sql, stored }
  }

  test('工具依序寫入評語、鎖定與評量，舊代理入口仍拒絕三種操作', async () => {
    const f = await fixture()
    const ops = [
      f.op('comment.save', { comment: '合成評語初稿' }),
      f.op('comment.save', { comment: '合成評語定稿', motto: '合成箴言' }, 1),
      f.op('comment.save', { observation: '合成觀察' }, 2),
      f.op('comment.set_lock', { comment_locked: true, motto_locked: true }, 3),
      f.op('comment.set_lock', { comment_locked: true, motto_locked: false }, 4),
      f.op('comment_assessment.save', { respect_1: '部分符合' }),
      f.op('comment_assessment.save', { respect_1: '完全符合' }, 1),
      f.op('comment_assessment.save', { group_activity: '合成活動' }, 2),
    ]
    const legacy = [ops[0], ops[3], ops[5]].map(operation => ({ ...operation, op_id: randomUUID() }))
    const rejected = await withViewRole(db, 'ppt_agent', client => agentSubmitAs(client, f.classId, legacy))
    expect(rejected.receipts.map(({ code }) => code)).toEqual(Array(3).fill('FORBIDDEN_ROLE'))
    const call_id = randomUUID()
    expect(await f.write(ops, { call_id })).toEqual({
      call_id, receipts: ops.map((operation, index) => receipt(operation, 'OK', index + 1)),
    })
  })

  test('未開放的生成及快選標籤在工具拒收，在 SQL 拒絕並留下收據', async () => {
    const f = await fixture()
    const ops = ['comment.request_generation', 'comment.apply_generated', 'comment_quick_tags.save']
      .map(type => f.op(type, {}))
    for (const operation of ops) {
      expect(await f.call('submit_operations', { call_id: randomUUID(), ops: [operation] })).toEqual(invalidTool)
    }
    expect(await f.stored(ops)).toEqual([])
    expect((await f.sql(ops)).map(({ code }) => code)).toEqual(Array(3).fill('FORBIDDEN_ROLE'))
    expect(await f.stored(ops)).toEqual(ops.map(({ op_id }) => ({
      op_id, code: 'FORBIDDEN_ROLE', status: 'rejected',
    })))
  })

  test('工具拒絕修改鎖定欄位的整筆操作，原值與同批解鎖續寫可成立', async () => {
    const f = await fixture()
    const target = { classId: f.classId, studentId: f.key.student_id }
    const save = f.op('comment.save', { comment: '合成原評語', observation: '合成原觀察', motto: '合成原箴言' })
    const lock = f.op('comment.set_lock', { comment_locked: true, motto_locked: true }, 1)
    await f.write([save, lock])
    const before = await commentRow(f.client, target)

    const rejected = [
      f.op('comment.save', { comment: '合成鎖定拒絕' }, 2),
      f.op('comment.save', { observation: '合成同行拒絕', comment: '合成鎖定拒絕' }, 2),
      f.op('comment.save', { motto: '' }, 2),
    ]
    const call_id = randomUUID()
    expect(await f.write(rejected, { call_id })).toEqual({
      call_id, receipts: rejected.map(op => receipt(op, 'COMMENT_LOCKED')),
    })
    expect(await f.stored(rejected)).toEqual(rejected.map(({ op_id }) => ({
      op_id, code: 'COMMENT_LOCKED', status: 'rejected',
    })))
    expect(await commentRow(f.client, target)).toEqual(before)

    const same = f.op('comment.save', { comment: '合成原評語', observation: '合成新觀察' }, 2)
    const unlock = f.op('comment.set_lock', { comment_locked: false, motto_locked: true }, 3)
    const change = f.op('comment.save', { comment: '合成新評語' }, { after_op: unlock.op_id })
    const ops = [same, unlock, change]
    const followup = randomUUID()
    expect(await f.write(ops, { call_id: followup })).toEqual({
      call_id: followup, receipts: ops.map((op, index) => receipt(op, 'OK', index + 3)),
    })
    const { comment, observation, motto, locked_comment, locked_motto, rev } = await commentRow(f.client, target)
    expect({ comment, observation, motto, locked_comment, locked_motto, rev }).toEqual({
      comment: '合成新評語', observation: '合成新觀察', motto: '合成原箴言',
      locked_comment: false, locked_motto: true, rev: 5,
    })
  })

  test('SQL 僅在 MCP 路徑擋鎖定變更，手動存檔保留另一欄的鎖定', async () => {
    const f = await fixture()
    const target = { classId: f.classId, studentId: f.key.student_id }
    const lock = f.op('comment.set_lock', { comment_locked: true, motto_locked: true })
    expect((await f.sql([lock])).map(({ code }) => code)).toEqual(['OK'])
    const edit = f.op('comment.save', { comment: '合成評語', observation: '合成觀察' }, 1)
    expect((await f.sql([edit])).map(({ code }) => code)).toEqual(['COMMENT_LOCKED'])
    expect(await f.stored([edit])).toEqual([{ op_id: edit.op_id, status: 'rejected', code: 'COMMENT_LOCKED' }])
    const teacherEdit = { ...edit, op_id: randomUUID(), class_id: f.classId }
    expect((await submit(f.client, teacherEdit)).code).toBe('OK')
    const { comment, observation, locked_comment, locked_motto } = await commentRow(f.client, target)
    expect({ comment, observation, locked_comment, locked_motto }).toEqual({
      comment: '合成評語', observation: '合成觀察', locked_comment: true, locked_motto: true,
    })

    const invalid = f.op('comment.save', { comment_locked: false }, 2)
    expect(await f.call('submit_operations', { call_id: randomUUID(), ops: [invalid] })).toEqual(invalidTool)
    expect((await f.sql([invalid])).map(({ code }) => code)).toEqual(['INVALID_PAYLOAD'])
  })

  test('評語工具保留舊欄位並投影原樣評量與兩組版本，可按座號續頁與原樣回寫', async () => {
    const f = await fixture()
    const fields = { observation: '合成觀察記號', comment: '合成評語記號', motto: '合成箴言記號' }
    const assessment = { group_activity: '合成評量記號', respect_1: '' }
    const save = f.op('comment.save', fields)
    const assess = f.op('comment_assessment.save', assessment)
    await f.write([save, assess], { note: '合成批次備註記號' })
    await f.client.query(
      "UPDATE ppt.students SET enrollment_status = 'transferred' WHERE class_id = $1 AND student_id = $2",
      [f.classId, f.studentIds[2]],
    )
    const old = await f.pool.query(
      'SELECT * FROM ppt_agent.mcp_read_comments($1, $2, $3, NULL, NULL, NULL, 30)',
      [hashMcpToken(f.token), f.classId, f.key.semester],
    )
    expect(old.fields.map(({ name }) => name)).toEqual([
      'class_id', 'student_id', 'seat_number', 'name', 'enrollment_status', 'semester', 'observation', 'comment', 'motto',
      'locked_comment', 'locked_motto', 'suggestion_comment', 'suggestion_motto', 'suggestion_id', 'rev', 'last_op_id',
    ])
    const first = await f.call('get_comments', { semester: f.key.semester, limit: 1 })
    const page = first.structuredContent
    expect(page.comments).toEqual([{
      ...old.rows[0], ...fields, rev: 1, last_op_id: save.op_id, assessment, assessment_rev: 1,
      assessment_last_op_id: assess.op_id,
    }])
    expect(JSON.stringify(first)).not.toContain('合成批次備註記號')
    const second = await f.call('get_comments', { semester: f.key.semester, limit: 1, cursor: page.next_cursor })
    expect(second.structuredContent).toEqual({
      comments: [{ ...old.rows[1], assessment: {}, assessment_rev: 0, assessment_last_op_id: null }],
      next_cursor: null,
    })
    const [row] = page.comments
    const { observation, comment, motto } = row
    const ops = [
      f.op('comment.save', { observation, comment, motto }, row.rev),
      f.op('comment_assessment.save', row.assessment, row.assessment_rev),
    ]
    const call_id = randomUUID()
    expect(await f.write(ops, { call_id })).toEqual({
      call_id, receipts: [receipt(ops[0], 'OK', 3), receipt(ops[1], 'OK', 4)],
    })
    const allFields = Object.fromEntries(expectedKeys.map((key, index) => [key, /_[1-5]$/.test(key)
      ? ['', '完全符合', '大部分符合', '部分符合', '待改進'][index % 5]
      : `合成評量 ${index + 1}`]))
    const fill = f.op('comment_assessment.save', allFields, row.assessment_rev)
    expect((await f.write([fill])).receipts).toEqual([receipt(fill, 'OK', 5)])
    const full = await f.call('get_comments', f.key)
    const [withAllFields] = full.structuredContent.comments
    expect(withAllFields.assessment).toEqual(allFields)
    const resend = f.op('comment_assessment.save', withAllFields.assessment, withAllFields.assessment_rev)
    expect((await f.write([resend])).receipts).toEqual([receipt(resend, 'OK', 6)])
  })

  test('新評語讀取函式驗雜湊狀態與雙重班級授權', async () => {
    const f = await fixture()
    const query = 'SELECT student_id FROM ppt_agent.mcp_read_comments_with_assessments($1, $2, $3, NULL, NULL, NULL, 30)'
    const read = (hash, classId = f.classId) => f.pool.query(query, [hash, classId, f.key.semester])
    const hash = hashMcpToken(f.token)
    expect((await read(hash)).rows).toEqual(f.studentIds.map(student_id => ({ student_id })))
    const regex = /^MCP_TOKEN_FORBIDDEN$/
    await expect(read('e'.repeat(64))).rejects.toThrow(regex)
    const other = await addAgentClass(f.client, 0)
    await expect(read(hash, other.classId)).rejects.toThrow(/^MCP_CLASS_FORBIDDEN$/)
    await f.client.query("DELETE FROM ppt.class_authorizations WHERE class_id = $1 AND actor_kind = 'agent'", [f.classId])
    await expect(read(hash)).rejects.toThrow(/^MCP_CLASS_FORBIDDEN$/)
    await f.client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = now() WHERE token_hash = $1', [hash])
    await expect(read(hash)).rejects.toThrow(regex)
    await f.client.query(
      'UPDATE ppt_web_state.mcp_tokens SET expires_at = NULL, revoked_at = now() WHERE token_hash = $1', [hash],
    )
    await expect(read(hash)).rejects.toThrow(regex)
  })

  test('只靠批次中的目標鍵可在另一段對話查閱並更正評語', async () => {
    const f = await fixture()
    const ops = [
      f.op('comment.save', { comment: '合成批次評語', observation: '合成批次觀察', motto: '合成批次箴言' }),
      f.op('comment.set_lock', { comment_locked: false, motto_locked: true }, 1),
      f.op('comment_assessment.save', { school_service: '合成批次評量' }),
    ]
    await f.write(ops, { note: '合成批次備註' })
    const batches = await f.call('get_agent_batches', {})
    const [batch] = batches.structuredContent.batches
    expect(batch.members).toEqual(ops.map(({ op_id, type }) => ({
      op_id, type, status: 'committed', code: 'OK', can_undo: false, ...f.key,
    })))
    for (const marker of ['合成批次評語', '合成批次觀察', '合成批次箴言', '合成批次評量', '合成批次備註', '測試01']) {
      expect(JSON.stringify(batches)).not.toContain(marker)
    }
    const { student_id, semester } = batch.members.find(({ type }) => type === 'comment.save')
    const { structuredContent: { comments: [row] } } = await f.call('get_comments', { student_id, semester })
    const correction = f.op('comment.save', { student_id, semester, comment: '合成更正評語' }, row.rev)
    const call_id = randomUUID()
    expect(await f.write([correction], { call_id })).toEqual({
      call_id, receipts: [receipt(correction, 'OK', 4)],
    })
  })

  test('三種過期收據只投影目標及版本，其餘拒絕不回傳現況或正文', async () => {
    const f = await fixture()
    const seed = [
      f.op('comment.save', { comment: '合成原評語記號', observation: '合成原觀察記號', motto: '合成原箴言記號' }),
      f.op('comment.set_lock', { comment_locked: true, motto_locked: false }, 1),
      f.op('comment_assessment.save', { school_service: '合成原評量記號' }),
    ]
    const markers = [
      '測試01', '合成原評語記號', '合成原觀察記號', '合成原箴言記號', '合成原評量記號', '合成批次備註記號',
      '合成送入評語記號', '合成送入觀察記號', '合成送入評量記號',
    ]
    const assertPrivate = value => {
      for (const marker of markers) expect(JSON.stringify(value)).not.toContain(marker)
    }
    const created = await f.call('submit_operations', { call_id: randomUUID(), ops: seed, note: markers[5] })
    assertPrivate(created)
    expect(created.structuredContent.receipts).toEqual(seed.map((op, index) => receipt(op, 'OK', index + 1)))

    const stale = [
      f.op('comment.save', { comment: markers[6], observation: markers[7] }),
      f.op('comment.set_lock', { comment_locked: false, motto_locked: false }),
      f.op('comment_assessment.save', { school_service: markers[8] }),
    ]
    const locked = f.op('comment.save', { comment: markers[6], observation: markers[7] }, 2)
    const other = await addAgentClass(f.client)
    await f.client.query("UPDATE ppt.students SET name = '測試01' WHERE class_id = $1", [other.classId])
    const rejected = stale.flatMap(operation => [other.studentId, randomUUID()].map(student_id => ({
      ...operation, op_id: randomUUID(), payload: { ...operation.payload, student_id },
    })))
    const call_id = randomUUID()
    const response = await f.call('submit_operations', { call_id, ops: [...stale, locked, ...rejected] })
    assertPrivate(response)
    expect(response.structuredContent).toEqual({
      call_id,
      receipts: [
        ...stale.map((op, index) => ({
          ...receipt(op, 'STALE_STATE'),
          current: { ...f.key, rev: index === 2 ? 1 : 2, last_op_id: seed[index === 2 ? 2 : 1].op_id },
        })),
        receipt(locked, 'COMMENT_LOCKED'),
        ...rejected.map(op => receipt(op, 'NOT_FOUND')),
      ],
    })
    expect(await f.stored(rejected)).toEqual(rejected.map(({ op_id }) => ({ op_id, status: 'rejected', code: 'NOT_FOUND' })))
    const foreignCall = randomUUID()
    const foreign = await f.call('submit_operations', { class_id: other.classId, call_id: foreignCall, ops: rejected })
    expect(foreign.structuredContent).toEqual({ call_id: foreignCall, status: 'retry', code: 'CLASS_FORBIDDEN' })
    expect((await f.client.query('SELECT op_id FROM ppt.operations WHERE class_id = $1', [other.classId])).rows).toEqual([])

    await f.client.query("UPDATE ppt.classes SET status = 'archived' WHERE class_id = $1", [f.classId])
    const archived = stale.map(operation => ({ ...operation, op_id: randomUUID() }))
    const archivedCall = randomUUID()
    const archivedResult = await f.call('submit_operations', { call_id: archivedCall, ops: archived })
    assertPrivate(archivedResult)
    expect(archivedResult.structuredContent).toEqual({
      call_id: archivedCall, receipts: archived.map(op => receipt(op, 'CLASS_ARCHIVED')),
    })
    expect(await f.stored(archived)).toEqual(archived.map(({ op_id }) => ({ op_id, status: 'rejected', code: 'CLASS_ARCHIVED' })))
    assertPrivate(await f.call('get_agent_batches', {}))
  })

  test('工具拒收缺欄或非法欄位，SQL 對不合法本文留下拒絕收據', async () => {
    const f = await fixture()
    const invalid = [
      f.op('comment.save', { observation: '合'.repeat(5001) }),
      f.op('comment.save', { comment: '合'.repeat(2001) }),
      f.op('comment.save', { motto: '合'.repeat(201) }),
      f.op('comment.save', { comment_locked: false }),
      f.op('comment.save', {}),
      f.op('comment.set_lock', { motto_locked: false }),
      f.op('comment.set_lock', { comment_locked: true, motto_locked: '合成非法字串' }),
      f.op('comment_assessment.save', { respect_1: '合成無效評分' }),
      f.op('comment_assessment.save', { respect_6: '' }),
      f.op('comment_assessment.save', {}),
      f.op('comment_assessment.save', { group_activity: false }),
      f.op('comment.save', { comment: '', semester: '115-9' }),
      f.op('comment.save', { comment: '', student_id: '' }),
    ]
    const missingExpect = [
      f.op('comment.save', { comment: '' }),
      f.op('comment.set_lock', { comment_locked: false, motto_locked: false }),
      f.op('comment_assessment.save', { respect_1: '' }),
    ].map(({ op_id, type, payload }) => ({ op_id, type, payload }))
    for (const op of [...invalid, ...missingExpect]) {
      expect(await f.call('submit_operations', { call_id: randomUUID(), ops: [op] })).toEqual(invalidTool)
    }
    expect(await f.stored([...invalid, ...missingExpect])).toEqual([])
    expect((await f.sql(invalid)).map(({ code }) => code)).toEqual(invalid.map(() => 'INVALID_PAYLOAD'))
    expect(await f.stored(invalid)).toEqual(invalid.map(({ op_id }) => ({ op_id, status: 'rejected', code: 'INVALID_PAYLOAD' })))
  })

  test('清空四種欄位照樣寫入，老師摘要保留新建、缺鍵、鎖定與清空的逐欄前後值', async () => {
    const f = await fixture()
    const text = { observation: '合成逐欄觀察', comment: '合成逐欄評語', motto: '合成逐欄箴言' }
    const assess = { respect_1: '完全符合', respect_suggestion: '合成逐欄建議' }
    const seed = [
      f.op('comment.save', text),
      f.op('comment.set_lock', { comment_locked: false, motto_locked: true }, 1),
      f.op('comment_assessment.save', assess),
      f.op('comment_assessment.save', { group_activity: '合成首次活動' }, 1),
    ]
    const clear = [
      f.op('comment.save', { comment: '' }, 2),
      f.op('comment.save', { observation: '' }, 3),
      f.op('comment_assessment.save', { respect_1: '' }, 2),
      f.op('comment_assessment.save', { respect_suggestion: '' }, 3),
    ]
    const before = await f.write(seed)
    const after = await f.write(clear)
    expect(after.receipts).toEqual(clear.map((op, index) => receipt(op, 'OK', index + 5)))
    const target = { classId: f.classId, studentId: f.key.student_id }
    const { observation, comment, motto, locked_motto } = await commentRow(f.client, target)
    expect({ observation, comment, motto, locked_motto }).toEqual({
      observation: '', comment: '', motto: text.motto, locked_motto: true,
    })
    expect((await f.client.query(
      'SELECT fields FROM ppt.comment_assessments WHERE class_id = $1 AND student_id = $2 AND semester = $3',
      [f.classId, f.key.student_id, f.key.semester],
    )).rows).toEqual([{ fields: { respect_1: '', respect_suggestion: '', group_activity: '合成首次活動' } }])

    const summaries = await queryAgentBatches(f.client, f.classId, new Date())
    const select = batch => ({
      seats: batch.seats,
      members: batch.members.map(({ result, can_undo, student, student_id, semester, changes }) => ({
        result, can_undo, student, student_id, semester, changes: [...changes].sort((a, b) => a.field.localeCompare(b.field)),
      })),
    })
    const expected = changes => ({
      seats: [1], members: changes.map(entries => ({
        result: 'correctable', can_undo: false, student: { id: f.key.student_id, seat: 1, name: '測試01' }, ...f.key,
        changes: entries.map(([field, before, after]) => ({ field, before, after })),
      })),
    })
    expect(select(summaries.find(({ batch_id }) => batch_id === before.call_id))).toEqual(expected([
      [['comment', '', text.comment], ['motto', '', text.motto], ['observation', '', text.observation]],
      [['motto_locked', false, true]],
      [['respect_1', '', assess.respect_1], ['respect_suggestion', '', assess.respect_suggestion]],
      [['group_activity', '', '合成首次活動']],
    ]))
    expect(select(summaries.find(({ batch_id }) => batch_id === after.call_id))).toEqual(expected([
      [['comment', text.comment, '']], [['observation', text.observation, '']],
      [['respect_1', assess.respect_1, '']], [['respect_suggestion', assess.respect_suggestion, '']],
    ]))
  })

  test.each([false, true])('混合批次撤銷只還原點數，評語與評量保留可更正（工具回覆 %s）', async useTool => {
    const f = await fixture()
    const target = { classId: f.classId, studentId: f.key.student_id }
    const initial = f.op('comment.save', { comment: '合成撤銷前評語' })
    await f.write([initial])
    const mixed = [
      f.op('comment_assessment.save', { school_service: '合成不可撤評量' }),
      f.op('comment.set_lock', { comment_locked: false, motto_locked: true }, 1),
      f.op('comment.save', { comment: '合成不可撤評語' }, 2),
      { op_id: randomUUID(), type: 'points.adjust', payload: { student_id: f.key.student_id, amount: 4 } },
    ]
    const batch_id = randomUUID()
    await f.write(mixed, { call_id: batch_id })
    const individual = mixed.slice(0, 3).map(({ op_id }) => ({
      op_id: randomUUID(), type: 'op.undo', payload: { target_op_id: op_id },
    }))
    expect(await f.stored(individual)).toEqual([])
    const call_id = randomUUID()
    expect(await f.write(individual, { call_id })).toEqual({
      call_id, receipts: individual.map(op => receipt(op, 'NOT_UNDOABLE')),
    })
    expect(await f.stored(individual)).toEqual(individual.map(({ op_id }) => ({
      op_id, status: 'rejected', code: 'NOT_UNDOABLE',
    })))
    const undo = { op_id: randomUUID(), type: 'batch.undo', payload: { batch_id, expect_op_count: 4 } }
    const before = await commentRow(f.client, target)
    const assessmentQuery = 'SELECT * FROM ppt.comment_assessments WHERE class_id = $1'
    const assessmentBefore = (await f.client.query(assessmentQuery, [f.classId])).rows
    const raw = useTool ? await f.call('submit_operations', { call_id: randomUUID(), ops: [undo] }) : await f.sql([undo])
    const [reply] = useTool ? raw.structuredContent.receipts : raw
    const [points, ...changes] = mixed.toReversed()
    if (useTool) {
      expect(reply.result.items).toEqual([
        { target_op_id: points.op_id, code: 'OK' },
        ...changes.map(({ op_id }) => ({ target_op_id: op_id, code: 'NOT_UNDOABLE' })),
      ])
      for (const marker of ['合成撤銷前評語', '合成不可撤評量', '合成不可撤評語', '測試01']) {
        expect(JSON.stringify(raw)).not.toContain(marker)
      }
    } else {
      expect(reply.result.items.map(({ target_op_id, outcome, code }) => ({ target_op_id, outcome, code }))).toEqual([
        { target_op_id: points.op_id, outcome: 'undone', code: undefined },
        ...changes.map(({ op_id }) => ({ target_op_id: op_id, outcome: 'skipped', code: 'NOT_UNDOABLE' })),
      ])
    }
    expect(await commentRow(f.client, target)).toEqual(before)
    expect((await f.client.query(assessmentQuery, [f.classId])).rows).toEqual(assessmentBefore)
    const batches = await queryAgentBatches(f.client, f.classId, new Date())
    expect(batches.find(row => row.batch_id === batch_id).members.map(({ result, can_undo }) => ({ result, can_undo }))).toEqual([
      ...Array.from({ length: 3 }, () => ({ result: 'correctable', can_undo: false })),
      { result: 'undone', can_undo: false },
    ])
  })

  test('本機 HTTP 讀原值、同批解鎖後修改，再用讀到的原值還原並鎖回', async () => {
    const f = await fixture(true)
    const original = { observation: '合成原始觀察', comment: '合成原始評語', motto: '合成原始箴言' }
    const assessment = { respect_1: '部分符合', cleanliness_2: '待改進', group_activity: '合成原始活動' }
    const seed = [
      f.op('comment.save', original),
      f.op('comment.set_lock', { comment_locked: true, motto_locked: false }, 1),
      f.op('comment_assessment.save', assessment),
    ]
    await f.write(seed)
    const read = async () => {
      const { structuredContent } = await f.call('get_comments', f.key)
      return structuredContent.comments[0]
    }
    const row = await read()
    const unlock = f.op('comment.set_lock', { comment_locked: false, motto_locked: row.locked_motto }, row.rev)
    const edit = f.op('comment.save', { comment: '合成修改評語' }, { after_op: unlock.op_id })
    const observation = f.op('comment.save', { observation: '合成修改觀察' }, { after_op: edit.op_id })
    const motto = f.op('comment.save', { motto: '合成修改箴言' }, { after_op: observation.op_id })
    const assess = f.op('comment_assessment.save', {
      respect_1: '', cleanliness_2: '大部分符合', group_activity: '合成修改活動',
    }, row.assessment_rev)
    const changes = [unlock, edit, observation, motto, assess]
    const edited = await f.write(changes)
    expect(edited.receipts).toEqual(changes.map((op, index) => receipt(op, 'OK', index + 4)))
    const changed = await read()
    expect(changed).toEqual({
      ...row, comment: '合成修改評語', observation: '合成修改觀察', motto: '合成修改箴言',
      locked_comment: false, rev: row.rev + 4, last_op_id: motto.op_id,
      assessment: { respect_1: '', cleanliness_2: '大部分符合', group_activity: '合成修改活動' },
      assessment_rev: row.assessment_rev + 1, assessment_last_op_id: assess.op_id,
    })
    const summary = (await queryAgentBatches(f.client, f.classId, new Date())).find(({ batch_id }) => batch_id === edited.call_id)
    expect(summary.members.flatMap(member => member.changes).sort((a, b) => a.field.localeCompare(b.field))).toEqual([
      { field: 'cleanliness_2', before: '待改進', after: '大部分符合' },
      { field: 'comment', before: row.comment, after: changed.comment },
      { field: 'comment_locked', before: true, after: false },
      { field: 'group_activity', before: assessment.group_activity, after: changed.assessment.group_activity },
      { field: 'motto', before: row.motto, after: changed.motto },
      { field: 'observation', before: row.observation, after: changed.observation },
      { field: 'respect_1', before: '部分符合', after: '' },
    ])
    const restore = f.op('comment.save', { comment: row.comment, observation: row.observation, motto: row.motto }, changed.rev)
    const restoreLock = f.op('comment.set_lock', {
      comment_locked: row.locked_comment, motto_locked: row.locked_motto,
    }, { after_op: restore.op_id })
    const restoreAssessment = f.op('comment_assessment.save', row.assessment, changed.assessment_rev)
    const restoration = [restore, restoreLock, restoreAssessment]
    expect((await f.write(restoration)).receipts).toEqual(restoration.map((op, index) => receipt(op, 'OK', index + 9)))
    expect(await read()).toEqual({
      ...row, rev: changed.rev + 2, last_op_id: restoreLock.op_id,
      assessment_rev: changed.assessment_rev + 1, assessment_last_op_id: restoreAssessment.op_id,
    })
  })
})
