import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { requireRound, setEnrollment } from '../../db-v2/test-support/correction-rounds.js'
import { assignTask, markSubmission } from '../../db-v2/test-support/submission-flow.js'
import { describeDatabase } from '../../db-v2/test-support/suite.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { createMcpTools } from './tools.js'

test('工具說明完整列出在家自學不能記訂正', () => {
  expect(createMcpTools(null).findTool('submit_operations').description).toBe('有序提交點收、加扣分、規則、作業、訂正、點數更正、購買商品、使用道具、商品設定、村莊資料與封存、村民名冊、不用交的科目、小隊、公告與座位表、規則與職務設定、值日生、發放薪資、村莊設定、評語與評量。改鎖定的欄位要先解鎖。座位表同一格不能同時放學生和物件。在家自學的學生不能記訂正。可撤銷本班的單筆操作或小野的整批，回傳逐筆收據。')
})

function operation(target, studentId) {
  const { op_id, type, payload } = requireRound({ ...target, studentId })
  return { op_id, type, payload }
}

function rejected({ op_id }) {
  return { op_id, status: 'rejected', code: 'INVALID_TRANSITION', class_seq: null, replayed: false }
}

function committed({ op_id }, class_seq) {
  return { op_id, status: 'committed', code: 'OK', class_seq, replayed: false }
}

describeDatabase('小野記訂正收據', () => {
  let db
  beforeAll(async () => { db = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await db?.close() }, 15000)

  async function fixture() {
    const { client } = db
    const group = await addAgentClass(client, 3)
    const { classId } = group
    await client.query(
      "UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [classId],
    )
    const target = await assignTask(client, group, { title: '合成作業' })
    const pool = db.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成權杖', '--class', classId], value => { token = value })
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())

    async function write(callId, ops) {
      const response = await app.inject({
        method: 'POST', url: '/mcp',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'submit_operations', arguments: { class_id: classId, call_id: callId, ops },
        } },
      })
      expect(response.statusCode).toBe(200)
      const { result } = response.json()
      expect(result?.isError, result?.content[0].text).toBeUndefined()
      return result
    }

    return { target, client, write }
  }

  test('混合名單在家自學被拒時回完整收據與可讀原因', async () => {
    const { target, client, write } = await fixture()
    const studentId = target.studentIds[1]
    await setEnrollment(client, { ...target, studentId }, 'home_study')
    const ops = target.studentIds.map(id => operation(target, id))
    const callId = randomUUID()
    const result = await write(callId, ops)

    const rejection = { ...rejected(ops[1]), current: { reason: 'home_study' } }
    const data = { call_id: callId, receipts: [committed(ops[0], 2), rejection, committed(ops[2], 3)] }
    expect.soft(result.structuredContent.receipts[1]).toEqual(rejection)
    expect.soft(result.structuredContent).toEqual(data)
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify(result.structuredContent) },
      { type: 'text', text: `操作 ${ops[1].op_id}：學生 ${studentId} 在家自學，不能記訂正。` },
    ])
  })

  test('在學學生因請假被拒時收據與訊息維持原樣', async () => {
    const { target, client, write } = await fixture()
    await markSubmission(client, target, 'leave')
    const op = operation(target, target.studentId)
    const callId = randomUUID()
    const result = await write(callId, [op])
    expect(result.structuredContent).toEqual({ call_id: callId, receipts: [rejected(op)] })
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }])
  })
})
