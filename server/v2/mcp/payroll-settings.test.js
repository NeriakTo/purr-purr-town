import { randomUUID } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { splitSubmitBatches } from '../../../src/revamp/net/batches.js'
import { createUndoOperation } from '../../../src/revamp/ops/undo.js'
import { openQueueDatabase, saveLocalLogin } from '../../../src/revamp/storage/queue-storage.js'
import { addAgentClass, setAgentLimits } from '../../db-v2/test-support/agent-fixtures.js'
import { withViewRole } from '../../db-v2/test-support/agent-views.js'
import { addClass, submit, teacher } from '../../db-v2/test-support/operations.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { queryAgentBatches } from '../read/agent-batches.js'
import { createTestApp } from '../test-support/app.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { createTestSession } from '../test-support/fixtures.js'
import { sendOps } from '../test-support/ops.js'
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

  async function fixture(http = false) {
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
    const origin = http ? await app.listen({ host: '127.0.0.1', port: 0 }) : null

    async function call(name, args) {
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
      const payload = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name, arguments: { class_id: classId, ...args },
      } }
      const response = origin ? await fetch(origin + '/mcp', { method: 'POST', headers, body: JSON.stringify(payload) })
        : await app.inject({ method: 'POST', url: '/mcp', headers, payload })
      expect(response.status ?? response.statusCode).toBe(200)
      return (await response.json()).result
    }

    async function write(ops) {
      const result = await call('submit_operations', { call_id: randomUUID(), ops })
      expect(result.isError, result.content[0].text).toBeUndefined()
      return result.structuredContent.receipts
    }

    async function sql(ops, callId = randomUUID()) {
      const { rows: [{ receipt }] } = await pool.query(
        'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS receipt',
        [hashMcpToken(token), classId, callId, JSON.stringify(ops)],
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
    const retiredJobId = randomUUID()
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
    const retiredJob = op('job.save', {
      job_id: retiredJobId, title: '合成停用職務', salary: 3, cycle: 'daily', icon: '合成圖示', category: '合成類別',
    }, 0)
    const retireJob = op('job.retire', { job_id: retiredJobId }, 1)
    const seed = [rule, event, retired, retiredJob, retireJob, ...duties, ...settingOps]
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
    const jobsPage = await f.read('get_jobs', { limit: 1 })
    expect(jobsPage).toEqual({
      jobs: [{ ...retiredJob.payload, salary: '3', enabled: false, assignee_ids: [], is_duty_job: false,
        rev: 2, last_op_id: retireJob.op_id }],
      next_cursor: expect.any(String),
    })
    const migrationJobsPage = await f.read('get_jobs', { cursor: jobsPage.next_cursor })
    expect(migrationJobsPage).toEqual({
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
    const roundTripJobs = [...jobsPage.jobs, ...migrationJobsPage.jobs].map(
      ({ job_id, title, salary, cycle, icon, category, rev }) => op('job.save', {
        job_id, title, salary: Number(salary), cycle, ...(icon !== null && { icon }), ...(category !== null && { category }),
      }, rev),
    )
    const roundTrip = [
      ...roundTripRules, ...roundTripJobs,
      ...dutiesPage.duties.map(({ date, student_ids, rev }) => op('duty.set', { date, student_ids }, rev)),
      ...settingsPage.settings.map(({ key, value, rev }) => op('setting.set', { key, value }, rev)),
    ]
    const receipts = await f.write(roundTrip)
    expect(outcomes(receipts)).toEqual(roundTrip.map(operation => outcome(operation)))
    const { rows } = await f.client.query(`
      SELECT receipt->'result'->'noop' AS noop FROM unnest($1::text[]) WITH ORDINALITY AS ids(op_id, position)
      JOIN ppt.operations USING (op_id) WHERE class_id = $2 ORDER BY position
    `, [roundTrip.map(operation => operation.op_id), f.classId])
    expect(rows.map(({ noop }) => noop)).toEqual([true, false, false, ...Array(roundTrip.length - 3).fill(true)])
    expect((await f.read('get_rules')).rules[1].enabled).toBe(true)
    expect((await f.read('get_jobs')).jobs[0].enabled).toBe(true)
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

  test('摘要顯示職務規則值日與設定的清空、前後值及逐人薪資', async () => {
    const f = await fixture()
    const student = { id: f.studentId, seat: 1, name: '測試01' }
    const job = { job_id: randomUUID(), title: '合成職務', salary: 11, cycle: 'daily', icon: '合成圖示', category: '合成類別' }
    const rule = { rule_id: randomUUID(), kind: 'manual', name: '合成規則', amount: 3, icon: '合成圖示', category: '合成類別' }
    const seed = [
      op('job.save', job, 0), op('job.set_assignees', { job_id: job.job_id, student_ids: [student.id] }, 1),
      op('payroll.run', { job_ids: [job.job_id], pay_date: date }),
      op('rule.save', rule, 0), op('setting.set', { key: 'dutyJobId', value: job.job_id }, 0),
      op('duty.set', { date, student_ids: [student.id] }, 0), op('duty.pay', { date }),
      op('setting.set', { key: 'shopMeta', value: { name: '合成商店', note: '合成商店備註' } }, 0),
      op('setting.set', { key: 'semesterPeriods', value: { '115-1': {}, '115-2': {} } }, 0),
    ]
    const jobWithoutDecoration = { job_id: job.job_id, title: job.title, salary: job.salary, cycle: job.cycle }
    const ruleWithoutDecoration = { rule_id: rule.rule_id, kind: rule.kind, name: rule.name, amount: rule.amount }
    const corrections = [
      op('job.save', jobWithoutDecoration, 2),
      op('job.set_assignees', { job_id: job.job_id, student_ids: [] }, 3),
      op('duty.set', { date, student_ids: [] }, 1),
      op('rule.save', ruleWithoutDecoration, 1),
      op('rule.retire', { rule_id: rule.rule_id }, 2),
      op('setting.set', { key: 'shopMeta', value: { name: '合成商店' } }, 1),
      op('setting.set', { key: 'semesterPeriods', value: { '115-1': {} } }, 1),
      op('job.retire', { job_id: job.job_id }, 4),
    ]
    const originalBatch = randomUUID()
    const correctionBatch = randomUUID()
    expect(outcomes(await f.sql(seed, originalBatch))).toEqual(seed.map(operation => outcome(operation)))
    expect(outcomes(await f.sql(corrections, correctionBatch))).toEqual(corrections.map(operation => outcome(operation)))
    const batches = await queryAgentBatches(f.client, f.classId, new Date())
    const first = batches.find(batch => batch.batch_id === originalBatch)
    const second = batches.find(batch => batch.batch_id === correctionBatch)
    expect(first.seats).toEqual([1])
    expect(second.seats).toEqual([1])
    const jobRef = { id: job.job_id, title: job.title }
    const ruleRef = { id: rule.rule_id, name: rule.name }
    const added = (field, after) => ({ field, after })
    const modified = (field, before, after) => ({ field, before, after })
    const cleared = [modified('icon', '合成圖示', null), modified('category', '合成類別', null)]
    expect(first.members[0].changes).toEqual([
      ...['title', 'salary', 'icon', 'cycle', 'category'].map(field => added(field, job[field])), added('disabled', false),
    ])
    expect(first.members[3].changes).toEqual([
      ...['name', 'amount', 'icon', 'category'].map(field => added(field, rule[field])), added('disabled', false),
      added('kind', 'manual'), added('event', null),
    ])
    expect(first.members[4].changes).toEqual([added('dutyJobId', jobRef)])
    expect(second.members.map(({ result, can_undo, changes }) => ({ result, can_undo, changes }))).toEqual([
      cleared, [modified('assignees', [student], [])], [modified('roster', [student], [])], cleared,
      [modified('disabled', false, true)],
      [modified('shopMeta', seed[7].payload.value, corrections[5].payload.value)],
      [modified('semesterPeriods', seed[8].payload.value, corrections[6].payload.value)],
      [modified('disabled', false, true), modified('duty_job', jobRef, null)],
    ].map(changes => ({ result: 'correctable', can_undo: false, changes })))
    expect(second.members.map(({ job, rule, date, setting, students }) => ({ job, rule, date, setting, students }))).toEqual([
      { job: jobRef }, { job: jobRef, students: [student] }, { date, students: [student] },
      { rule: ruleRef }, { rule: ruleRef }, { setting: { key: 'shopMeta' } },
      { setting: { key: 'semesterPeriods' } }, { job: jobRef },
    ].map(fields => ({ job: undefined, rule: undefined, date: undefined, setting: undefined, students: undefined, ...fields })))
    const { amount, can_undo, changes, paid, skipped_counts, students, jobs } = first.members[2]
    expect({ amount, can_undo, changes, paid, skipped_counts, students, jobs }).toEqual({
      amount: null, can_undo: true, changes: [{ entity: 'account', key: { student_id: student.id }, prev_rev: 1, rev: 2 }],
      paid: [{ student, job: jobRef, period: date, amount: 11 }],
      skipped_counts: { already_paid: 0, legacy_period: 0, duty_job: 0 }, students: [student], jobs: [jobRef],
    })
    const restore = [
      op('job.save', job, 5),
      op('job.set_assignees', seed[1].payload, 6),
      op('rule.save', rule, 3),
      op('duty.set', seed[5].payload, 2),
      ...[seed[4], seed[8], seed[7]].map(({ payload }) => op('setting.set', payload, 2)),
    ]
    expect(outcomes(await f.write(restore))).toEqual(restore.map(operation => outcome(operation)))
    expect(await f.read('get_jobs')).toEqual({
      jobs: [{ ...job, salary: '11', assignee_ids: [student.id], is_duty_job: true, enabled: true, rev: 7,
        last_op_id: restore[1].op_id }], next_cursor: null,
    })
    expect(await f.read('get_rules')).toEqual({
      rules: [{ ...rule, amount: '3', event: null, enabled: true, rev: 4, last_op_id: restore[2].op_id }], next_cursor: null,
    })
    expect(await f.read('get_duties')).toEqual({
      duties: [{ ...seed[5].payload, rev: 3, last_op_id: restore[3].op_id }], next_cursor: null,
    })
    expect(await f.read('get_settings')).toEqual({
      settings: restore.slice(4).map(({ payload, op_id }) => ({ ...payload, rev: 3, last_op_id: op_id })), next_cursor: null,
    })
  })

  test.each(['payroll.run', 'duty.pay'])('網站用摘要的 %s 收據建立單筆撤銷並還原帳戶', async type => {
    const f = await fixture()
    const batchId = randomUUID()
    const operationsForType = operations(f.studentId)
    const setup = type === 'payroll.run' ? operationsForType.slice(0, 4) : operationsForType.slice(5, 9)
    expect(outcomes(await f.sql(setup, batchId))).toEqual(setup.map(operation => outcome(operation)))
    const target = setup.at(-1)
    const [batch] = await queryAgentBatches(f.client, f.classId, new Date())
    const original = batch.members.find(member => member.op_id === target.op_id)
    expect(original.can_undo).toBe(true)
    expect(original.changes).toEqual([
      { entity: 'account', key: { student_id: f.studentId }, prev_rev: 1, rev: 2 },
    ])
    const queue = await openQueueDatabase({ factory: new IDBFactory() })
    onTestFinished(() => queue.close())
    const scope = { classId: f.classId, accountId: '合成老師' }
    await saveLocalLogin(queue, { accountId: scope.accountId })
    const reversal = await createUndoOperation(queue, scope, original, { randomUUID, now: Date.now }, {
      status: 'committed', changes: original.changes,
    })
    expect(reversal.kind).toBe('created')
    const { bodies, blocked } = splitSubmitBatches({ classId: f.classId, operations: [reversal.operation] })
    expect(blocked).toBeNull()
    const app = createTestApp(db, { pool: f.pool })
    onTestFinished(() => app.close())
    const token = await createTestSession(f.client, teacher.id)
    const response = await sendOps({ app, token }, bodies[0])
    expect(response.statusCode).toBe(200)
    expect(outcomes(response.json().receipts)).toEqual([outcome(reversal.operation)])
    const { rows } = await f.client.query(
      'SELECT balance FROM ppt.accounts WHERE class_id = $1 AND student_id = $2', [f.classId, f.studentId],
    )
    expect(rows.map(({ balance }) => Number(balance))).toEqual([0])
    const replay = { ...target, op_id: randomUUID() }
    expect((await f.write([replay]))[0].result.paid).toHaveLength(1)
  })

  test('只能更正的七種操作不接受單筆撤銷，混合批次只撤銷薪資與加扣分', async () => {
    const f = await fixture()
    const seed = operations(f.studentId)
    const seedBatch = randomUUID()
    expect(outcomes(await f.sql(seed, seedBatch))).toEqual(seed.map(operation => outcome(operation)))
    const correctables = [0, 2, 4, 7, 9, 12, 13].map(index => op('op.undo', { target_op_id: seed[index].op_id }))
    const disallowed = correctables.map(operation => outcome(operation, 'NOT_UNDOABLE'))
    expect(outcomes(await f.sql(correctables))).toEqual(disallowed)
    expect(await f.stored(correctables)).toEqual(disallowed)

    for (const useTool of [false, true]) {
      const newJob = randomUUID()
      const newRule = randomUUID()
      const prepared = [
        op('job.save', { job_id: newJob, title: '合成可撤薪資', salary: 9, cycle: 'daily' }, 0),
        op('job.set_assignees', { job_id: newJob, student_ids: [f.studentId] }, 1),
        op('rule.save', { rule_id: newRule, kind: 'manual', name: '合成可更正規則', amount: 1 }, 0),
      ]
      expect(outcomes(await f.sql(prepared))).toEqual(prepared.map(operation => outcome(operation)))
      const [rule, pay, points] = [
        op('rule.save', { ...prepared[2].payload, amount: 2 }, 1),
        op('payroll.run', { job_ids: [newJob], pay_date: date }),
        op('points.adjust', { student_id: f.studentId, amount: 4 }),
      ]
      const batch_id = randomUUID()
      await f.sql([rule, pay, points], batch_id)
      const undo = op('batch.undo', { batch_id, expect_op_count: 3 })
      const [receipt] = await (useTool ? f.write([undo]) : f.sql([undo]))
      const { items } = receipt.result
      if (useTool) expect(items).toEqual([
        { target_op_id: points.op_id, code: 'OK' }, { target_op_id: pay.op_id, code: 'OK' },
        { target_op_id: rule.op_id, code: 'NOT_UNDOABLE' },
      ])
      else expect(items.map(({ target_op_id, outcome, code }) => ({ target_op_id, outcome, ...(code && { code }) }))).toEqual([
        { target_op_id: points.op_id, outcome: 'undone' }, { target_op_id: pay.op_id, outcome: 'undone' },
        { target_op_id: rule.op_id, outcome: 'skipped', code: 'NOT_UNDOABLE' },
      ])
      const batches = await queryAgentBatches(f.client, f.classId, new Date())
      const batch = batches.find(batch => batch.batch_id === batch_id)
      expect(batch.members.map(({ result }) => result)).toEqual(['correctable', 'undone', 'undone'])
    }
  })

  test('四支 SQL 讀取都檢查權杖與班級交集，分頁上限由 SQL 執行', async () => {
    const f = await fixture()
    const classOnly = (await addAgentClass(f.client, 0)).classId
    const tokenOnly = (await addClass(f.client, { students: [] })).classId
    const seed = async (classes, state) => {
      const hash = hashMcpToken(randomUUID())
      await f.client.query(`
        INSERT INTO ppt_web_state.mcp_tokens(token_id, token_hash, label, class_ids, expires_at, revoked_at)
        VALUES ($1, $2, '合成讀取權杖', $3,
          CASE WHEN $4 = 'expired' THEN now() ELSE NULL END,
          CASE WHEN $4 = 'revoked' THEN now() ELSE NULL END)
      `, [randomUUID(), hash, classes, state])
      return hash
    }
    const valid = await seed([f.classId, tokenOnly], 'valid')
    const expired = await seed([f.classId], 'expired')
    const revoked = await seed([f.classId], 'revoked')
    const functions = [
      ['mcp_get_rule_catalog', ['$1', '$2', 'NULL', '$3']],
      ['mcp_get_jobs', ['$1', '$2', 'NULL', '$3']],
      ['mcp_get_duties', ['$1', '$2', 'NULL', 'NULL', '$3']],
      ['mcp_get_settings', ['$1', '$2']],
    ]
    for (const [name, params] of functions) {
      const query = (hash, classId, limit = 1) => f.pool.query(
        'SELECT * FROM ppt_agent.' + name + '(' + params.join(', ') + ')',
        [hash, classId, ...(params.includes('$3') ? [limit] : [])],
      )
      expect((await query(valid, f.classId)).rows).toEqual([])
      for (const [hash, classId] of [
        [expired, f.classId], [revoked, f.classId], ['0'.repeat(64), f.classId],
        [valid, classOnly], [valid, tokenOnly],
      ]) {
        await expect(query(hash, classId)).rejects.toHaveProperty('code', '42501')
      }
      if (params.includes('$3')) await expect(query(valid, f.classId, 101)).rejects.toHaveProperty('code', '22023')
    }
  })

  test('規則與值日的既有業務拒絕、跨班和封存各留正式收據', async () => {
    const f = await fixture()
    const foreign = await fixture()
    const setup = operations(f.studentId)
    const foreignSetup = operations(foreign.studentId)
    expect(outcomes(await f.sql(setup))).toEqual(setup.map(operation => outcome(operation)))
    expect(outcomes(await foreign.sql(foreignSetup))).toEqual(foreignSetup.map(operation => outcome(operation)))
    const disabledJob = setup[0].payload.job_id
    const activeJob = setup[5].payload.job_id
    const eventRule = setup[10].payload
    const manualRule = setup[9].payload
    const secondEvent = { ...eventRule, rule_id: randomUUID() }
    const prepare = [
      op('rule.retire', { rule_id: eventRule.rule_id }, 1), op('rule.save', secondEvent, 0),
      op('duty.set', { date, student_ids: [] }, 1),
    ]
    expect(outcomes(await f.sql(prepare))).toEqual(prepare.map(operation => outcome(operation)))
    const invalid = [
      op('rule.save', { ...eventRule, rule_id: randomUUID() }, 0),
      op('rule.save', eventRule, 2),
      op('rule.save', { ...manualRule, kind: 'event', event: 'correction.overdue' }, 3),
      op('rule.save', { ...secondEvent, event: 'correction.overdue' }, 1),
      op('rule.save', { ...manualRule, event: 'submission.late' }, 3),
      op('rule.save', { ...manualRule, kind: 'event' }, 3),
      op('rule.save', { ...manualRule, rule_id: '合成非第四版規則編號' }, 0),
      op('job.save', { ...setup[0].payload, job_id: '合成非第四版職務編號' }, 0),
    ]
    const foreignJob = foreignSetup[5].payload.job_id
    const missing = [
      op('job.set_assignees', { job_id: activeJob, student_ids: [foreign.studentId] }, 1),
      op('duty.set', { date, student_ids: [foreign.studentId] }, 2),
      op('payroll.run', { job_ids: [foreignJob], pay_date: date }),
      op('setting.set', { key: 'dutyJobId', value: foreignJob }, 1),
      op('setting.set', { key: 'dutyJobId', value: randomUUID() }, 1),
      op('rule.retire', { rule_id: foreignSetup[9].payload.rule_id }, 3),
      op('job.retire', { job_id: foreignJob }, 1),
    ]
    const inactive = [
      op('job.set_assignees', { job_id: disabledJob, student_ids: [] }, 4),
      op('setting.set', { key: 'dutyJobId', value: disabledJob }, 1),
    ]
    const empty = op('duty.pay', { date })
    const rules = [
      ...invalid.map(operation => [operation, 'INVALID_PAYLOAD']),
      ...missing.map(operation => [operation, 'NOT_FOUND']),
      ...inactive.map(operation => [operation, 'ENTITY_INACTIVE']),
      [empty, 'INVALID_TRANSITION'],
    ]
    const ops = rules.map(([operation]) => operation)
    const expected = rules.map(([operation, code]) => outcome(operation, code))
    expect(await f.write(ops)).toEqual(expected.map(result => ({ ...result, class_seq: null, replayed: false })))
    expect(await f.stored(ops)).toEqual(expected)
    expect((await foreign.read('get_jobs')).jobs.find(({ job_id }) => job_id === foreignJob).rev).toBe(1)
    expect((await foreign.read('get_rules')).rules.find(
      ({ rule_id }) => rule_id === foreignSetup[9].payload.rule_id,
    ).rev).toBe(3)

    const { rows: before } = await f.client.query('SELECT count(*)::int FROM ppt.operations')
    const callId = randomUUID()
    const wrongClass = await f.pool.query(
      'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS receipt',
      [hashMcpToken(f.token), foreign.classId, callId, JSON.stringify([op('duty.pay', { date })])],
    )
    expect(wrongClass.rows).toEqual([{ receipt: { call_id: callId, status: 'retry', code: 'CLASS_FORBIDDEN' } }])
    expect((await f.client.query('SELECT count(*)::int FROM ppt.operations')).rows).toEqual(before)

    const shared = [
      op('job.save', foreignSetup[5].payload, 0), op('rule.save', foreignSetup[9].payload, 0),
    ]
    expect(outcomes(await f.write(shared))).toEqual(shared.map(operation => outcome(operation)))
    expect((await f.read('get_jobs')).jobs.find(({ job_id }) => job_id === foreignJob).rev).toBe(1)

    expect(outcomes(await f.write([op('class.set_status', { status: 'archived' }, 1)]))).toEqual([
      { op_id: expect.any(String), status: 'committed', code: 'OK' },
    ])
    const closed = [...new Map(operations(f.studentId).map(operation => [operation.type, operation])).values()]
    const closedExpected = closed.map(operation => outcome(operation, 'CLASS_ARCHIVED'))
    expect(await f.write(closed)).toEqual(closedExpected.map(result => ({ ...result, class_seq: null, replayed: false })))
    expect(await f.stored(closed)).toEqual(closedExpected)
  })

  test.each(['payroll.run', 'duty.pay'])('%s 的舊期別、重發、歸零與撤銷沿用既有薪資行為', async type => {
    const f = await fixture()
    const duty = type === 'duty.pay'
    const prior = '2026-11-30'
    const job_id = randomUUID()
    const student_id = f.studentId
    const setup = [
      op('job.save', { job_id, title: '合成發薪職務', salary: 7, cycle: 'daily' }, 0),
      ...(duty ? [
        op('setting.set', { key: 'dutyJobId', value: job_id }, 0),
        op('duty.set', { date: prior, student_ids: [student_id] }, 0),
        op('duty.set', { date, student_ids: [student_id] }, 0),
      ] : [op('job.set_assignees', { job_id, student_ids: [student_id] }, 1)]),
    ]
    expect(outcomes(await f.write(setup))).toEqual(setup.map(operation => outcome(operation)))
    const pay = (day, options) => op(type, duty ? { date: day, ...options } : { job_ids: [job_id], pay_date: day, ...options })
    const key = day => duty ? { date: day, student_id } : { job_id, period: day, student_id }
    const balance = async () => Number((await f.client.query(
      'SELECT balance FROM ppt.accounts WHERE class_id = $1 AND student_id = $2', [f.classId, student_id],
    )).rows[0].balance)
    const write = async operation => (await f.write([operation]))[0]
    const skipped = async (operation, reason, entry) => {
      const receipt = await write(operation)
      expect(receipt).toEqual(committed(operation, expect.any(Number), { paid: [], skipped: [{ ...entry, reason }] }))
      const batches = await queryAgentBatches(f.client, f.classId, new Date())
      const member = batches.flatMap(batch => batch.members).find(candidate => candidate.op_id === operation.op_id)
      expect(member.skipped_counts).toEqual({ already_paid: 0, legacy_period: 0, duty_job: 0, [reason]: 1 })
    }
    const payOne = async (operation, day) => {
      const receipt = await write(operation)
      expect(receipt).toEqual(committed(operation, expect.any(Number), {
        paid: [{ ...key(day), transaction_id: expect.any(String), amount: 7 }], skipped: [],
      }))
      return receipt.result.paid[0].transaction_id
    }
    const undo = async target => {
      const reversal = op('op.undo', { target_op_id: target.op_id })
      expect(outcomes([await write(reversal)])).toEqual([outcome(reversal)])
    }

    await skipped(pay(prior), 'legacy_period', { ...key(prior), ...(!duty && { student_id: null }) })
    expect(await balance()).toBe(0)
    const legacy = pay(prior, { include_legacy_periods: true })
    await payOne(legacy, prior)
    expect(await balance()).toBe(7)
    await undo(legacy)
    expect(await balance()).toBe(0)

    const initial = pay(date)
    await payOne(initial, date)
    await skipped(pay(date), 'already_paid', key(date))
    expect(await balance()).toBe(7)
    await undo(initial)
    expect(await balance()).toBe(0)
    const teacherPay = pay(date)
    expect(outcomes([await submit(f.client, { ...teacherPay, class_id: f.classId })])).toEqual([outcome(teacherPay)])
    await undo(teacherPay)
    const transaction_id = await payOne(pay(date), date)
    const correction = op('tx.correct', { transaction_id, expect_effective_amount: 7, new_amount: 0 })
    expect(outcomes([await write(correction)])).toEqual([outcome(correction)])
    expect(await balance()).toBe(0)
    await skipped(pay(date), 'already_paid', key(date))
    expect(await balance()).toBe(0)
  })

  test('經本機 MCP 讀寫與回復，批次換對話找得到更正目標且回覆無私有內容', async () => {
    const f = await fixture(true)
    const [student, second] = f.studentIds
    const rule_id = randomUUID()
    const job_id = randomUUID()
    const names = {
      student: '測試01', teacher: '合成村長記號', alias: '合成班級別名記號',
      rule: '合成規則原名稱記號', job: '合成職務原名稱記號', newJob: '合成職務新名稱記號',
      task: '合成任務原類型記號', shop: '合成商店名稱記號', note: '合成呼叫備註記號',
      newRule: '合成規則新名稱記號', newTask: '合成任務新類型記號',
    }
    const originalRule = { rule_id, kind: 'manual', name: names.rule, amount: 4, icon: '合成規則原圖示' }
    const originalJob = { job_id, title: names.job, salary: 8, cycle: 'daily' }
    const seed = [
      op('class.update_info', { name: '合成村莊', alias: names.alias, teacher_name: names.teacher, school_year: '115' }, 1),
      op('rule.save', originalRule, 0), op('job.save', originalJob, 0),
      op('job.set_assignees', { job_id, student_ids: [student] }, 1), op('duty.set', { date, student_ids: [student] }, 0),
      op('setting.set', { key: 'taskTypes', value: [names.task] }, 0),
      op('setting.set', { key: 'shopMeta', value: { name: names.shop } }, 0),
    ]
    const write = async (operations, call_id = randomUUID()) => {
      const response = await f.call('submit_operations', { call_id, note: names.note, ops: operations })
      expect(response.isError).toBeUndefined()
      noMarkers(response)
      return response.structuredContent.receipts
    }
    function noMarkers(value, visible = []) {
      const wire = JSON.stringify(value)
      for (const [key, marker] of Object.entries(names)) {
        if (visible.includes(key)) expect(wire).toContain(marker)
        else expect(wire).not.toContain(marker)
      }
    }
    const read = async (tool, visible) => {
      const response = await f.call(tool)
      expect(response.isError).toBeUndefined()
      noMarkers(response, visible)
      return response.structuredContent
    }
    const state = async (markers = ['rule', 'job', 'task']) => {
      const { rules: [rule] } = await read('get_rules', [markers[0]])
      const { jobs: [job] } = await read('get_jobs', [markers[1]])
      const { duties: [duty] } = await read('get_duties')
      const { settings } = await read('get_settings', [markers[2], 'shop'])
      return { rule, job, duty, settings, task: settings.find(({ key }) => key === 'taskTypes') }
    }
    expect(outcomes(await write(seed.slice(1)))).toEqual(seed.slice(1).map(operation => outcome(operation)))
    expect(outcomes(await f.write([seed[0]]))).toEqual([outcome(seed[0])])
    const before = await state()

    const changeBatch = randomUUID()
    const changes = [
      op('rule.save', { ...originalRule, icon: undefined, name: names.newRule }, before.rule.rev),
      op('job.set_assignees', { job_id, student_ids: [second] }, before.job.rev),
      op('duty.set', { date, student_ids: [second] }, before.duty.rev),
      op('setting.set', { key: 'taskTypes', value: [names.newTask] }, before.task.rev),
      op('payroll.run', { job_ids: [job_id], pay_date: date }),
    ]
    const receipts = await write(changes, changeBatch)
    expect(outcomes(receipts)).toEqual(changes.map(operation => outcome(operation)))
    expect(receipts[4].result).toEqual({
      paid: [{ job_id, period: date, student_id: second, amount: 8, transaction_id: expect.any(String) }], skipped: [],
    })
    const after = await state(['newRule', 'job', 'newTask'])
    expect(after.rule.icon).toBeNull()
    expect([after.job.assignee_ids, after.duty.student_ids, after.task.value]).toEqual([[second], [second], [names.newTask]])
    const teacherBatch = (await queryAgentBatches(f.client, f.classId, new Date())).find(batch => batch.batch_id === changeBatch)
    expect(teacherBatch.seats).toEqual([1, 2])
    expect(teacherBatch.members[0].changes).toEqual([
      { field: 'name', before: names.rule, after: names.newRule }, { field: 'icon', before: originalRule.icon, after: null },
    ])
    expect(teacherBatch.members[4].paid).toEqual([
      { student: { id: second, seat: 2, name: '測試02' }, job: { id: job_id, title: names.job }, period: date, amount: 8 },
    ])

    const batch = (await read('get_agent_batches')).batches.find(({ batch_id }) => batch_id === changeBatch)
    const ruleTarget = batch.members.find(({ type }) => type === 'rule.save')
    const restore = [
      op('op.undo', { target_op_id: batch.members.find(({ type }) => type === 'payroll.run').op_id }),
      op('rule.save', {
        rule_id: ruleTarget.rule_id, kind: before.rule.kind, name: before.rule.name,
        amount: Number(before.rule.amount), icon: before.rule.icon,
      }, after.rule.rev),
      op('job.set_assignees', { job_id, student_ids: before.job.assignee_ids }, after.job.rev),
      op('duty.set', { date, student_ids: before.duty.student_ids }, after.duty.rev),
      op('setting.set', { key: before.task.key, value: before.task.value }, after.task.rev),
    ]
    expect(outcomes(await write(restore))).toEqual(restore.map(operation => outcome(operation)))
    const restored = await state()
    expect([restored.rule.icon, restored.job.assignee_ids, restored.duty.student_ids, restored.task.value]).toEqual([
      before.rule.icon, before.job.assignee_ids, before.duty.student_ids, before.task.value,
    ])

    const dutyJob = op('setting.set', { key: 'dutyJobId', value: job_id }, 0)
    const retire = op('job.retire', { job_id }, restored.job.rev)
    expect((await write([dutyJob, retire]))[1].result).toEqual({ duty_job_cleared: true })
    const dutySalary = op('duty.pay', { date })
    expect(await write([dutySalary])).toEqual([
      { ...outcome(dutySalary, 'INVALID_TRANSITION'), class_seq: null, replayed: false },
    ])
    const stopped = (await read('get_agent_batches')).batches.flatMap(({ members }) => members)
      .find(({ type }) => type === 'job.retire')
    expect(stopped).toEqual({ ...outcome(retire), type: 'job.retire', can_undo: false, job_id, duty_job_cleared: true })
    const { jobs: [retired] } = await read('get_jobs', ['job'])
    const { settings } = await read('get_settings', ['task', 'shop'])
    const emptyDuty = settings.find(({ key }) => key === 'dutyJobId')
    expect(emptyDuty.value).toBeNull()
    const revive = op('job.save', {
      job_id: stopped.job_id, title: names.newJob, salary: Number(retired.salary), cycle: retired.cycle,
    }, retired.rev)
    const restoreDuty = op('setting.set', { key: emptyDuty.key, value: stopped.job_id }, emptyDuty.rev)
    expect(outcomes(await write([revive, restoreDuty]))).toEqual([outcome(revive), outcome(restoreDuty)])
    const staleJob = op('job.save', originalJob, retired.rev)
    expect(await write([staleJob])).toEqual([
      stale(staleJob, { job_id, rev: retired.rev + 1, last_op_id: revive.op_id, value: { disabled: false } }),
    ])
    await state(['rule', 'newJob', 'task'])
    const resumed = op('duty.pay', { date })
    expect((await write([resumed]))[0].result).toEqual({
      paid: [{ date, student_id: student, transaction_id: expect.any(String), amount: 8 }], skipped: [],
    })
    const undoMixed = op('batch.undo', { batch_id: changeBatch, expect_op_count: 5 })
    expect(outcomes(await write([undoMixed]))).toEqual([outcome(undoMixed)])
    await read('get_agent_batches')
  })
})
