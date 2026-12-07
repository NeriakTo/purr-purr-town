import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'

const operation = (type, payload, rev) => ({
  op_id: randomUUID(), type, payload, ...(rev !== undefined && { expect: { rev } }),
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野村莊讀寫', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture() {
    const { client } = database
    const target = await addAgentClass(client, 2)
    await client.query(
      "UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [target.classId],
    )
    const pool = database.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成村莊', '--class', target.classId], value => { token = value })
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())

    async function call(name, args = {}) {
      const response = await app.inject({
        method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + token },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name, arguments: { class_id: target.classId, ...args },
        } },
      })
      expect(response.statusCode).toBe(200)
      return response.json().result
    }

    async function sql(ops, callId = randomUUID()) {
      const { rows: [{ receipt }] } = await pool.query(
        'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS receipt',
        [hashMcpToken(token), target.classId, callId, JSON.stringify(ops)],
      )
      return receipt
    }

    return { ...target, client, call, sql }
  }

  test('MCP 可依序提交十一種村莊操作，接受老師可儲存的空值及座位物件', async () => {
    const f = await fixture()
    const [student_id, second] = f.studentIds
    const announcement_id = randomUUID()
    const ops = [
      operation('class.update_info', { name: '合成村莊', alias: '', teacher_name: '', school_year: '115' }, 1),
      operation('class.set_status', { status: 'archived' }, 2),
      operation('class.set_status', { status: 'active' }, 3),
      operation('student.add', { student_id: randomUUID(), name: '測試03', seat_number: 3 }),
      operation('student.update_profile', { student_id, name: '測試11', seat_number: 11, avatar: null }, 1),
      operation('student.set_enrollment', { student_id, enrollment_status: 'home_study' }, 2),
      operation('student.set_exempt_rules', { student_id, rules: [{ keyword: '合成規則', taskType: '合成類型' }] }, 3),
      operation('student.set_exempt_rules', { student_id, rules: [] }, 4),
      operation('group.save', { group_key: 'team', name: '合成小隊', leader_student_id: second }, 0),
      operation('group.assign_students', { items: [{ student_id, group_key: 'team', expect: { rev: 5 } }] }),
      operation('group.assign_students', { items: [{ student_id, group_key: 'unassigned', expect: { rev: 6 } }] }),
      operation('group.save', { group_key: 'team', name: '合成小隊', leader_student_id: null }, 1),
      operation('announcement.save', { announcement_id, text: '合成公告', color: '', rotation: -1.5 }, 0),
      operation('announcement.save', { announcement_id, text: '合成新公告' }, 1),
      operation('announcement.remove', { announcement_id }, 2),
      operation('seating.save', {
        rows: 2, cols: 2, view: 'teacher', seats: { '1_1': student_id },
        objects: { legacy: null, '1_2': { type: 'custom' } }, custom_objects: [false, 2, { name: '合成物件' }],
      }, 0),
      operation('seating.save', { rows: 2, cols: 2, view: 'teacher', seats: {}, objects: {}, custom_objects: [] }, 1),
    ]
    const response = await f.call('submit_operations', { call_id: randomUUID(), ops })
    expect(response.isError, response.content[0].text).toBeUndefined()
    expect(response.structuredContent.receipts.map(({ code }) => code)).toEqual(ops.map(() => 'OK'))
  })

  test('新增村民帶版本在工具層不落庫，在 SQL 層留下拒絕收據', async () => {
    const f = await fixture()
    const op = operation('student.add', { student_id: randomUUID(), name: '測試03', seat_number: 3 }, 0)
    const response = await f.call('submit_operations', { call_id: randomUUID(), ops: [op] })
    expect(response).toMatchObject({ isError: true, content: [{ text: '工具參數不合法' }] })
    const stored = () => f.client.query('SELECT code FROM ppt.operations WHERE op_id = $1', [op.op_id])
    expect((await stored()).rows).toEqual([])
    expect((await f.sql([op])).receipts).toMatchObject([{ code: 'INVALID_PAYLOAD' }])
    expect((await stored()).rows).toEqual([{ code: 'INVALID_PAYLOAD' }])
  })
})
