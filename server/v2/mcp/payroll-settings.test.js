import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass, setAgentLimits } from '../../db-v2/test-support/agent-fixtures.js'
import { withViewRole } from '../../db-v2/test-support/agent-views.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'

const op = (type, payload, rev) => ({
  op_id: randomUUID(), type, payload, ...(rev !== undefined && { expect: { rev } }),
})
const date = '2026-12-07'
const toolError = { isError: true, content: [{ type: 'text', text: '工具參數不合法' }] }
const outcomes = receipts => receipts.map(({ op_id, status, code }) => ({ op_id, status, code }))
const outcome = (operation, code = 'OK') => ({
  op_id: operation.op_id, status: code === 'OK' ? 'committed' : 'rejected', code,
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野的規則、職務、值日、薪資與設定', () => {
  let db
  beforeAll(async () => { db = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await db?.close() }, 15000)

  async function fixture() {
    const { client } = db
    const target = await addAgentClass(client, 2)
    const { classId } = target
    await client.query(
      "UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [classId],
    )
    await client.query("UPDATE ppt.classes SET cutover_date = '2026-12-01' WHERE class_id = $1", [classId])
    const pool = db.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成權杖', '--class', classId], value => { token = value })
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())

    async function call(name, args) {
      const response = await app.inject({
        method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + token },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name, arguments: { class_id: classId, ...args },
        } },
      })
      expect(response.statusCode).toBe(200)
      return response.json().result
    }

    async function write(ops) {
      const result = await call('submit_operations', { call_id: randomUUID(), ops })
      expect(result.isError, result.content[0].text).toBeUndefined()
      return result.structuredContent.receipts
    }

    async function sql(ops) {
      const { rows: [{ receipt }] } = await pool.query(
        'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS receipt',
        [hashMcpToken(token), classId, randomUUID(), JSON.stringify(ops)],
      )
      return receipt.receipts
    }

    async function stored(ops) {
      const { rows } = await client.query(
        'SELECT op_id, status, code FROM ppt.operations WHERE class_id = $1 AND op_id = ANY($2)',
        [classId, ops.map(({ op_id }) => op_id)],
      )
      return ops.flatMap(({ op_id }) => rows.filter(row => row.op_id === op_id))
    }

    return { ...target, client, pool, token, call, write, sql, stored }
  }

  function operations(studentId) {
    const job = { job_id: randomUUID(), title: '合成職務', salary: 10, cycle: 'daily' }
    const duty = { ...job, job_id: randomUUID(), title: '合成值日職務' }
    const manual = { rule_id: randomUUID(), kind: 'manual', name: '合成規則', amount: 2 }
    const event = { ...manual, rule_id: randomUUID(), kind: 'event', event: 'submission.late' }
    return [
      op('job.save', job, 0),
      op('job.save', { ...job, salary: 20 }, 1),
      op('job.set_assignees', { job_id: job.job_id, student_ids: [studentId] }, 2),
      op('payroll.run', { job_ids: [job.job_id], pay_date: date }),
      op('job.retire', { job_id: job.job_id }, 3),
      op('job.save', duty, 0),
      op('setting.set', { key: 'dutyJobId', value: duty.job_id }, 0),
      op('duty.set', { date, student_ids: [studentId] }, 0),
      op('duty.pay', { date }),
      op('rule.save', manual, 0),
      op('rule.save', event, 0),
      op('rule.save', { ...manual, amount: 3 }, 1),
      op('rule.retire', { rule_id: manual.rule_id }, 2),
      op('setting.set', { key: 'taskTypes', value: ['合成任務'] }, 0),
      op('setting.set', { key: 'currency', value: { base: {}, tier1: { rate: 10 }, tier2: { rate: 10 } } }, 0),
      op('setting.set', { key: 'schoolCommentClass', value: { grade: 1, classNum: 2 } }, 0),
    ]
  }

  test('固定入口可依序完成九種類型，舊入口對九種仍拒絕', async () => {
    const f = await fixture()
    const ops = operations(f.studentId)
    const legacy = [...new Map(ops.map(operation => [operation.type, operation])).values()]
      .map(operation => ({ ...operation, op_id: randomUUID() }))
    const rejected = await withViewRole(db, 'ppt_agent', client => agentSubmitAs(client, f.classId, legacy))
    expect(outcomes(rejected.receipts)).toEqual(legacy.map(operation => outcome(operation, 'FORBIDDEN_ROLE')))
    expect(outcomes(await f.write(ops))).toEqual(ops.map(operation => outcome(operation)))
  })

  test('SQL 拒絕修改自動操作上限並留收據，同批業務設定照常成立', async () => {
    const f = await fixture()
    await setAgentLimits(f.client, f.classId)
    const readLimits = async () => (await f.client.query(
      "SELECT value, rev FROM ppt.settings_entries WHERE class_id = $1 AND key = 'agentLimits'", [f.classId],
    )).rows
    const before = await readLimits()
    const limits = op('setting.set', {
      key: 'agentLimits', value: { ...before[0].value, max_points_per_tx: 1 },
    }, before[0].rev)
    const setting = op('setting.set', { key: 'shopMeta', value: { name: '合成商店' } }, 0)
    const expected = [outcome(limits, 'FORBIDDEN_ROLE'), outcome(setting)]
    expect(outcomes(await f.sql([limits, setting]))).toEqual(expected)
    expect(await f.stored([limits, setting])).toEqual(expected)
    expect(await readLimits()).toEqual(before)
  })

  test('工具拒絕自動操作上限與兩種發薪的版本參數，SQL 發薪拒絕照樣留收據', async () => {
    const f = await fixture()
    const limits = op('setting.set', { key: 'agentLimits', value: {} }, 0)
    const salary = op('payroll.run', { job_ids: [randomUUID()] }, 1)
    const dutySalary = op('duty.pay', { date }, 1)
    for (const operation of [limits, salary, dutySalary]) {
      expect(await f.call('submit_operations', { call_id: randomUUID(), ops: [operation] })).toEqual(toolError)
    }
    expect(await f.stored([limits, salary, dutySalary])).toEqual([])
    const expected = [salary, dutySalary].map(operation => outcome(operation, 'INVALID_PAYLOAD'))
    expect(outcomes(await f.sql([salary, dutySalary]))).toEqual(expected)
    expect(await f.stored([salary, dutySalary])).toEqual(expected)
  })
})
