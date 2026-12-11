import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { withViewRole } from '../../db-v2/test-support/agent-views.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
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

  async function fixture() {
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
    const key = { student_id: studentIds[0], semester: '115-1' }
    const op = (type, fields, expectRev = 0) => ({
      op_id: randomUUID(), type, payload: { ...key, ...fields },
      expect: typeof expectRev === 'number' ? { rev: expectRev } : expectRev,
    })
    async function call(name, args, bearer = token) {
      const response = await app.inject({
        method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + bearer },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name, arguments: { class_id: classId, ...args },
        } },
      })
      expect(response.statusCode).toBe(200)
      return response.json().result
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
    return { client, pool, classId, key, studentIds, op, call, write, sql, stored }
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
})
