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
const committed = (operation, class_seq, result) => ({
  ...outcome(operation), class_seq, replayed: false, ...(result && { result }),
})
const stale = (operation, current) => ({
  ...outcome(operation, 'STALE_STATE'), class_seq: null, replayed: false, current,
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

    async function read(name, args) {
      const result = await call(name, args)
      expect(result?.isError, result?.content[0].text).toBeUndefined()
      return result.structuredContent
    }

    return { ...target, client, pool, token, call, read, write, sql, stored }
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

  test('四支讀取保留版本、原值及陣列順序，游標續頁後可用現行值再送', async () => {
    const f = await fixture()
    const rule_id = '10000000-0000-4000-8000-000000000001'
    const eventId = '20000000-0000-4000-8000-000000000001'
    const job_id = '合成匯入職務編號'
    const student_ids = f.studentIds.toReversed()
    await f.client.query(
      "INSERT INTO ppt.jobs (class_id, job_id, title, salary, cycle, origin, assignee_ids) VALUES ($1, $2, '合成匯入職務', 15, 'daily', 'migration', $3)",
      [f.classId, job_id, JSON.stringify(student_ids)],
    )
    const rule = op('rule.save', { rule_id, kind: 'manual', name: '合成手動規則', amount: 2 }, 0)
    const event = op('rule.save', {
      rule_id: eventId, kind: 'event', event: 'submission.late', name: '合成事件規則', amount: -2,
      icon: '合成圖示', category: '合成類別',
    }, 0)
    const retired = op('rule.retire', { rule_id: eventId }, 1)
    const previousDate = '2026-12-06'
    const duties = [op('duty.set', { date, student_ids }, 0), op('duty.set', { date: previousDate, student_ids: [] }, 0)]
    const settings = {
      currency: { base: {}, tier1: { rate: 10 }, tier2: { rate: 20 } }, correctionOverdueGraceDays: 4,
      currentSemester: null, taskTypes: ['合成任務'], ruleCategories: [],
      semesterPeriods: { '115-1': { start: date } }, shopMeta: { name: '合成商店' },
      dutyJobId: job_id, schoolCommentClass: { grade: 1, classNum: 2 },
    }
    const settingOps = Object.entries(settings).map(([key, value]) => op('setting.set', { key, value }, 0))
    const seed = [rule, event, retired, ...duties, ...settingOps]
    expect(outcomes(await f.write(seed))).toEqual(seed.map(operation => outcome(operation)))
    await setAgentLimits(f.client, f.classId)

    const rulesPage = await f.read('get_rules', { limit: 1 })
    expect(rulesPage).toEqual({
      rules: [{ ...rule.payload, amount: '2', event: null, icon: null, category: null, enabled: true, rev: 1, last_op_id: rule.op_id }],
      next_cursor: expect.any(String),
    })
    const eventsPage = await f.read('get_rules', { cursor: rulesPage.next_cursor })
    expect(eventsPage).toEqual({
      rules: [{ ...event.payload, amount: '-2', enabled: false, rev: 2, last_op_id: retired.op_id }], next_cursor: null,
    })
    const jobsPage = await f.read('get_jobs')
    expect(jobsPage).toEqual({
      jobs: [{ job_id, title: '合成匯入職務', salary: '15', cycle: 'daily', icon: null, category: null,
        enabled: true, assignee_ids: student_ids, is_duty_job: true, rev: 1, last_op_id: null }],
      next_cursor: null,
    })
    const dutiesPage = await f.read('get_duties', { limit: 1 })
    const expectedDuties = duties.map(({ payload, op_id }) => ({ ...payload, rev: 1, last_op_id: op_id }))
    expect(dutiesPage).toEqual({ duties: [expectedDuties[0]], next_cursor: expect.any(String) })
    expect(await f.read('get_duties', { cursor: dutiesPage.next_cursor })).toEqual({
      duties: [expectedDuties[1]], next_cursor: null,
    })
    expect(await f.read('get_duties', { date: previousDate })).toEqual({ duties: [expectedDuties[1]], next_cursor: null })
    const settingsPage = await f.read('get_settings')
    expect({
      ...settingsPage, settings: settingsPage.settings.toSorted((left, right) => left.key.localeCompare(right.key)),
    }).toEqual({
      settings: settingOps.map(({ payload, op_id }) => ({ ...payload, rev: 1, last_op_id: op_id }))
        .sort((left, right) => left.key.localeCompare(right.key)),
      next_cursor: null,
    })

    const roundTripRules = [...rulesPage.rules, ...eventsPage.rules].map(
      ({ rule_id, kind, event, name, amount, icon, category, rev }) => op('rule.save', {
        rule_id, kind, name, amount: Number(amount), ...(event !== null && { event }),
        ...(icon !== null && { icon }), ...(category !== null && { category }),
      }, rev),
    )
    const [{ title, salary, cycle, rev }] = jobsPage.jobs
    const roundTrip = [
      ...roundTripRules, op('job.save', { job_id, title, salary: Number(salary), cycle }, rev),
      ...dutiesPage.duties.map(({ date, student_ids, rev }) => op('duty.set', { date, student_ids }, rev)),
      ...settingsPage.settings.map(({ key, value, rev }) => op('setting.set', { key, value }, rev)),
    ]
    const receipts = await f.sql(roundTrip)
    expect(outcomes(receipts)).toEqual(roundTrip.map(operation => outcome(operation)))
    expect(receipts.map(receipt => receipt.result.noop)).toEqual([true, false, ...Array(roundTrip.length - 2).fill(true)])
    expect((await f.read('get_rules')).rules[1].enabled).toBe(true)
  })

  test('七種更正操作的過期收據只回指定的版本與狀態欄位', async () => {
    const f = await fixture()
    const job = { job_id: randomUUID(), title: '合成私有職務', salary: 6, cycle: 'daily' }
    const rule = { rule_id: randomUUID(), kind: 'manual', name: '合成私有規則', amount: 12 }
    const setting = { key: 'taskTypes', value: ['合成私有任務'] }
    const roster = { date, student_ids: [f.studentId] }
    const seed = [
      op('job.save', job, 0), op('rule.save', rule, 0), op('setting.set', setting, 0), op('duty.set', roster, 0),
    ]
    expect(await f.write(seed)).toEqual(seed.map((operation, index) => committed(operation, index + 1)))
    const [jobOp, ruleOp, settingOp, rosterOp] = seed
    const jobKey = { job_id: job.job_id }
    const ruleKey = { rule_id: rule.rule_id }
    const expectedJob = { ...jobKey, rev: 1, last_op_id: jobOp.op_id, value: { disabled: false } }
    const expectedRule = { ...ruleKey, rev: 1, last_op_id: ruleOp.op_id, value: { disabled: false } }
    const cases = [
      [op('job.save', { ...job, title: '合成請求職務' }, 99), expectedJob],
      [op('job.retire', jobKey, 99), expectedJob],
      [op('job.set_assignees', { ...jobKey, student_ids: [] }, 99), expectedJob],
      [op('rule.save', { ...rule, name: '合成請求規則' }, 99), expectedRule],
      [op('rule.retire', ruleKey, 99), expectedRule],
      [op('setting.set', { ...setting, value: ['合成請求任務'] }, 99), {
        key: setting.key, rev: 1, last_op_id: settingOp.op_id,
      }],
      [op('duty.set', { ...roster, student_ids: [] }, 99), { date, rev: 1, last_op_id: rosterOp.op_id }],
    ]
    expect(await f.write(cases.map(([operation]) => operation))).toEqual(
      cases.map(([operation, current]) => stale(operation, current)),
    )
  })

  test('逐筆薪資回傳發放與跳過，批次只留目標鍵和每位村民的薪資差額', async () => {
    const f = await fixture()
    const seed = operations(f.studentId)
    const call_id = randomUUID()
    const note = '合成批次備註記號'
    const { receipts } = await f.read('submit_operations', { call_id, note, ops: seed })
    const jobId = seed[0].payload.job_id
    const student_id = f.studentId
    const payrollPaid = [{ job_id: jobId, period: date, student_id, transaction_id: expect.any(String), amount: 20 }]
    const dutyPaid = [{ date, student_id, transaction_id: expect.any(String), amount: 10 }]
    expect(receipts).toEqual(seed.map((operation, index) => committed(operation, index + 1, [
      undefined, undefined, undefined, { paid: payrollPaid, skipped: [] }, { duty_job_cleared: false },
      undefined, undefined, undefined, { paid: dutyPaid, skipped: [] },
    ][index])))
    const dutyJob = { job_id: seed[5].payload.job_id }
    const duplicate = op('duty.pay', { date })
    const retire = op('job.retire', dutyJob, 1)
    const extraCall = randomUUID()
    const second = await f.read('submit_operations', { call_id: extraCall, note, ops: [duplicate, retire] })
    expect(second).toEqual({ call_id: extraCall, receipts: [
      committed(duplicate, 17, { paid: [], skipped: [{ date, student_id, reason: 'already_paid' }] }),
      committed(retire, 18, { duty_job_cleared: true }),
    ] })
    const batches = await f.read('get_agent_batches')
    const summary = (operation, fields, can_undo = false) => ({
      ...outcome(operation), type: operation.type, can_undo, ...fields,
    })
    expect(batches).toEqual({ next_cursor: null, batches: [
      { batch_id: extraCall, op_count: 2, effective_at: expect.any(String), undone: false, pending_held: false, members: [
        summary(duplicate, { date, paid_amounts: [] }, true),
        summary(retire, { ...dutyJob, duty_job_cleared: true }),
      ] },
      { batch_id: call_id, op_count: 16, effective_at: expect.any(String), undone: false, pending_held: false,
        members: seed.map((operation, index) => summary(operation, [
          { job_id: jobId }, { job_id: jobId }, { job_id: jobId },
          { job_ids: [jobId], pay_date: date, paid_amounts: [{ student_id, amount: 20 }] },
          { job_id: jobId, duty_job_cleared: false }, dutyJob, { key: 'dutyJobId' }, { date },
          { date, paid_amounts: [{ student_id, amount: 10 }] },
          { rule_id: seed[9].payload.rule_id }, { rule_id: seed[10].payload.rule_id },
          { rule_id: seed[9].payload.rule_id }, { rule_id: seed[9].payload.rule_id },
          { key: 'taskTypes' }, { key: 'currency' }, { key: 'schoolCommentClass' },
        ][index], index === 3 || index === 8)),
      },
    ] })
  })
})
