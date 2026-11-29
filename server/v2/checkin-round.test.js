import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { classSequence, submit } from '../db-v2/test-support/operations.js'
import { connectAsRole } from '../db-v2/test-support/roles.js'
import { addEventRule, addSubmission, addTask, setStatus, submissionRow } from '../db-v2/test-support/submissions.js'
import { createTestClass } from './test-support/fixtures.js'
import { cancelViaHttp } from './test-support/operation-http.js'
import { assertNoOperationWrites, envelope, retry, sendOps, serverTime, useOpsFixtures } from './test-support/ops.js'
import { sendRead } from './test-support/read.js'

async function makeRound(fixture, size = 1, existingTaskId) {
  const { client, teacher } = fixture
  const target = size === 1 ? fixture.target
    : await createTestClass(client, { owner: teacher, students: Array(size).fill('enrolled') })
  const taskId = existingTaskId ?? await addTask(client, target.classId)
  const ops = []
  const originals = []
  for (const [index, studentId] of target.studentIds.entries()) {
    const assignment = { ...target, taskId, studentId }
    if (!existingTaskId) await addSubmission(client, assignment)
    const automatic = index % 2 === 1
    const mark = automatic ? 'on_time' : 'missing'
    const op = setStatus(assignment, mark)
    if (automatic) op.payload.only_if_no_proposal = true
    ops.push(op)
    originals.push({
      op_id: op.op_id, student_id: studentId, seat: index + 1, name: '測試0' + (index + 1),
      mark, automatic, before: 'pending', estimated_deduction: automatic ? 0 : 5,
    })
  }
  const roundId = ops[0].op_id
  const batchId = size === 1 ? null : roundId
  const snapshot = {
    v: 1, round_id: roundId, task_id: taskId, title: '測試作業1', view_date: '2026-11-22',
    device_created_at: '2026-11-22T07:00:00.000Z', originals,
    skipped: [{ student_id: '測試04', seat: null, name: '測試04', reason: 'PROPOSAL_PENDING' }],
  }
  return { ...target, taskId, roundId, batchId, snapshot, ops }
}

function sendRound(fixture, round, { ops = round.ops, snapshot = round.snapshot, batchId = round.batchId, ...options } = {}) {
  return sendOps(fixture, envelope(round.classId, ops, { batch_id: batchId, checkin_round: snapshot }), options)
}

function readRound(fixture, round, roundId, options) {
  return sendRead(fixture, 'checkin-round', {
    class_id: round.classId, task_id: round.taskId, ...(roundId === undefined ? {} : { round_id: roundId }),
  }, options)
}

function expectReceipts(response, statuses) {
  expect(response.statusCode).toBe(200)
  expect(response.json().receipts.map(receipt => receipt.status)).toEqual(statuses)
  return response.json().receipts
}

async function countRounds(client, classId) {
  const { rows: [row] } = await client.query('SELECT count(*)::int AS count FROM ppt.checkin_rounds WHERE class_id = $1', [classId])
  return row.count
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('老師點收輪次', () => {
  const fixtureForTest = useOpsFixtures()

  function websiteFixture() {
    const fixture = fixtureForTest()
    const pool = fixture.database.createWebsitePool()
    return { ...fixture, pool, app: fixture.makeApp({ pool }) }
  }

  test('單筆空批號保存原始快照，讀回成立收據與復原收據', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture)
    await addEventRule(fixture.client, round.classId)
    const [receipt] = expectReceipts(await sendRound(fixture, round), ['committed'])
    const first = await readRound(fixture, round, round.roundId)
    expect(first.statusCode).toBe(200)
    expect(first.headers['cache-control']).toBe('no-store')
    expect(first.json()).toEqual({
      v: 1, server_time: serverTime, class_seq: 1,
      round: {
        ...round.snapshot, batch_id: null, created_by: fixture.teacher.id,
        registered_at: expect.any(String), registered_seq: expect.any(Number),
      },
      receipts: [{ op_id: round.roundId, receipt, undo_receipt: null }],
    })
    const undo = await submit(fixture.client, {
      class_id: round.classId, op_id: randomUUID(), type: 'op.undo', payload: { target_op_id: round.roundId },
    }, fixture.teacher)
    expect(undo.status).toBe('committed')
    expect((await readRound(fixture, round)).json()).toMatchObject({
      round: first.json().round, class_seq: 2, receipts: [{ op_id: round.roundId, receipt, undo_receipt: undo }],
    })
  })

  test('首筆延遲、分段、併送及重送只登錄一輪，混合收據按快照順序回傳', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture, 3)
    const [first, second, third] = round.ops
    const [rejected] = expectReceipts(await sendRound(fixture, round, {
      ops: [{ ...second, expect: { rev: 9 } }],
    }), ['rejected'])
    expect(rejected.code).toBe('STALE_STATE')
    const partial = (await readRound(fixture, round)).json()
    expect(partial.receipts).toEqual([{ op_id: second.op_id, receipt: rejected, undo_receipt: null }])
    expect(partial.class_seq).toBe(0)
    const segments = await Promise.all([first, third].map(op => sendRound(fixture, round, { ops: [op] })))
    for (const segment of segments) expectReceipts(segment, ['committed'])
    const complete = (await readRound(fixture, round)).json()
    expect(complete.round).toEqual(partial.round)
    expect(complete.receipts.map(({ op_id, receipt }) => [op_id, receipt.status])).toEqual([
      [first.op_id, 'committed'], [second.op_id, 'rejected'], [third.op_id, 'committed'],
    ])
    const repeated = expectReceipts(await sendRound(fixture, round, { ops: [first, third] }), ['committed', 'committed'])
    expect(repeated.every(receipt => receipt.replayed === true)).toBe(true)
    expect((await readRound(fixture, round)).json()).toEqual(complete)
    expect(await countRounds(fixture.client, round.classId)).toBe(1)
  })

  test('首筆取消不會登錄，其他原筆送達後可對回取消墓碑', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture, 2)
    const [first, second] = round.ops
    const cancelled = (await cancelViaHttp(fixture, first.op_id, round.classId)).json().receipt
    expect(cancelled).toMatchObject({ op_id: first.op_id, status: 'cancelled' })
    expectReceipts(await sendRound(fixture, round, { ops: [first] }), ['cancelled'])
    expect((await readRound(fixture, round)).json()).toMatchObject({ round: null, receipts: [], class_seq: 0 })
    const [receipt] = expectReceipts(await sendRound(fixture, round, { ops: [second] }), ['committed'])
    expect((await readRound(fixture, round)).json()).toMatchObject({
      receipts: [
        { op_id: first.op_id, receipt: cancelled, undo_receipt: null },
        { op_id: second.op_id, receipt, undo_receipt: null },
      ],
    })
  })

  test.each(['checkin_rounds', 'operations'])('%s 寫入失敗會一併回滾，解除故障後可重送', async table => {
    const fixture = websiteFixture()
    const { client } = fixture
    const round = await makeRound(fixture)
    await addEventRule(client, round.classId)
    await client.query(`ALTER TABLE ppt.${table} ADD CONSTRAINT test_block_insert CHECK (false) NOT VALID`)
    try {
      const response = await sendRound(fixture, round)
      expect(response.statusCode).toBe(200)
      expect(response.json().receipts).toEqual([retry(round.roundId, 'INTERNAL_ERROR')])
      await assertNoOperationWrites(client, round.roundId)
      expect(await countRounds(client, round.classId)).toBe(0)
      expect(await classSequence(client, round.classId)).toBe(0)
      expect(await submissionRow(client, round)).toMatchObject({ status: 'pending', rev: 1 })
    } finally {
      await client.query(`ALTER TABLE ppt.${table} DROP CONSTRAINT test_block_insert`)
    }
    expectReceipts(await sendRound(fixture, round), ['committed'])
    expect(await countRounds(client, round.classId)).toBe(1)
  })

  test('同輪 ID 快照衝突拒絕尚未送出的原筆，相同快照可續送', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture, 2)
    const [first, second] = round.ops
    expectReceipts(await sendRound(fixture, round, { ops: [first] }), ['committed'])
    const before = (await readRound(fixture, round)).json()
    const snapshot = { ...round.snapshot, title: '測試作業2' }
    const response = await sendRound(fixture, round, { ops: [second], snapshot })
    expect(response.json().receipts).toEqual([retry(second.op_id, 'BAD_ENVELOPE')])
    await assertNoOperationWrites(fixture.client, second.op_id)
    expect((await readRound(fixture, round)).json()).toEqual(before)
    expectReceipts(await sendRound(fixture, round, { ops: [second] }), ['committed'])
  })

  test('同班同批的正式收據仍須對上快照中的作業及原筆內容', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture, 2)
    const [first, second] = round.ops
    const [receipt] = expectReceipts(await sendRound(fixture, round, { ops: [first] }), ['committed'])
    const different = { ...second, payload: { ...second.payload, status: 'late', only_if_no_proposal: false } }
    expectReceipts(await sendOps(fixture, envelope(round.classId, [different], { batch_id: round.batchId })), ['committed'])
    expect((await readRound(fixture, round)).json()).toMatchObject({
      class_seq: 2, receipts: [{ op_id: first.op_id, receipt, undo_receipt: null }],
    })
  })

  test('拒絕偽造作業、原筆、批號、標記、推算旗標及超限或格式錯誤欄位', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture)
    const foreign = await createTestClass(fixture.client)
    const foreignTask = await addTask(fixture.client, foreign.classId)
    const [op] = round.ops
    const [original] = round.snapshot.originals
    const [skipped] = round.snapshot.skipped
    const withSnapshot = patch => ({ snapshot: { ...round.snapshot, ...patch } })
    for (const options of [
      { ...withSnapshot({ task_id: foreignTask }), ops: [{ ...op, payload: { ...op.payload, task_id: foreignTask } }] },
      withSnapshot({ round_id: randomUUID() }),
      { ...withSnapshot({ originals: [original, original] }), batchId: round.roundId },
      withSnapshot({ originals: [{ ...original, student_id: randomUUID() }] }),
      withSnapshot({ originals: [{ ...original, mark: 'late' }] }),
      withSnapshot({ originals: [{ ...original, mark: 'on_time', automatic: true }] }),
      withSnapshot({ originals: [{ ...original, name: '測'.repeat(501) }] }),
      withSnapshot({ view_date: '2026-02-30' }),
      withSnapshot({ skipped: [{ ...skipped, reason: '測試04' }] }),
      { batchId: round.roundId },
      { ops: [{ ...op, op_id: randomUUID() }] },
      { ops: [{ ...op, payload: { ...op.payload, only_if_no_proposal: true } }] },
    ]) {
      const response = await sendRound(fixture, round, options)
      expect(response.statusCode).toBe(200)
      expect(response.json().receipts).toEqual([retry(options.ops?.[0].op_id ?? op.op_id, 'BAD_ENVELOPE')])
    }
    await assertNoOperationWrites(fixture.client, op.op_id)
    expect(await countRounds(fixture.client, round.classId)).toBe(0)
  })

  test('最近輪按登錄序號，指定輪可回查，作業硬刪後輪次消失', async () => {
    const fixture = websiteFixture()
    const first = await makeRound(fixture)
    const second = await makeRound(fixture, 1, first.taskId)
    const absent = await readRound(fixture, first)
    expect(absent.statusCode).toBe(200)
    expect(absent.json()).toEqual({ v: 1, server_time: serverTime, class_seq: 0, round: null, receipts: [] })
    expectReceipts(await sendRound(fixture, first), ['committed'])
    const [op] = second.ops
    const [row] = second.snapshot.originals
    second.ops = [{ ...op, payload: { ...op.payload, status: 'late' }, expect: { rev: 2 } }]
    second.snapshot.originals = [{ ...row, mark: 'late', before: 'missing' }]
    second.snapshot.device_created_at = '2026-11-21T07:00:00.000Z'
    expectReceipts(await sendRound(fixture, second), ['committed'])
    const newest = (await readRound(fixture, first)).json().round
    const old = (await readRound(fixture, first, first.roundId)).json().round
    expect(newest.round_id).toBe(second.roundId)
    expect(newest.registered_seq).toBeGreaterThan(old.registered_seq)
    expect((await readRound(fixture, first, randomUUID())).json().round).toBeNull()
    for (const table of ['submissions', 'tasks']) {
      await fixture.client.query(`DELETE FROM ppt.${table} WHERE class_id = $1 AND task_id = $2`, [first.classId, first.taskId])
    }
    expect(await countRounds(fixture.client, first.classId)).toBe(0)
    expect((await readRound(fixture, first)).statusCode).toBe(404)
  })

  test('匿名、跨班、錯誤格式與資料庫故障各有錯誤碼，查詢不快取', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture)
    const foreign = await createTestClass(fixture.client)
    for (const [response, status, code] of [
      [await readRound(fixture, round, undefined, { token: null }), 401, 'AUTH_REQUIRED'],
      [await readRound(fixture, { ...round, classId: foreign.classId }), 403, 'CLASS_FORBIDDEN'],
      [await readRound(fixture, round, '無效'), 400, 'BAD_ENVELOPE'],
    ]) {
      expect(response.statusCode).toBe(status)
      expect(response.json()).toEqual({ error: { code } })
      expect(response.headers['cache-control']).toBe('no-store')
    }
    expect((await sendRound(fixture, round, { token: null })).statusCode).toBe(401)
    expect((await sendRound(fixture, { ...round, classId: foreign.classId })).statusCode).toBe(403)
    expect(await countRounds(fixture.client, round.classId)).toBe(0)
    expect(await countRounds(fixture.client, foreign.classId)).toBe(0)
    await fixture.client.query('ALTER TABLE ppt.checkin_rounds RENAME TO test_unavailable_rounds')
    try {
      const failed = await readRound(fixture, round)
      expect(failed.statusCode).toBe(500)
      expect(failed.json()).toEqual({ error: { code: 'INTERNAL_ERROR' } })
      expect(failed.headers['cache-control']).toBe('no-store')
    } finally {
      await fixture.client.query('ALTER TABLE ppt.test_unavailable_rounds RENAME TO checkin_rounds')
    }
  })

  test('同步與匯出不含輪次內容，舊請求仍可成立', async () => {
    const fixture = websiteFixture()
    const legacy = await makeRound(fixture)
    const original = await makeRound(fixture)
    expectReceipts(await sendOps(fixture, envelope(legacy.classId, legacy.ops)), ['committed'])
    expect((await readRound(fixture, legacy)).json().round).toBeNull()
    expectReceipts(await sendRound(fixture, original), ['committed'])
    for (const [endpoint, fields] of [['state', {}], ['changes', { since_seq: 1 }], ['export', {}]]) {
      const response = await sendRead(fixture, endpoint, { class_id: original.classId, ...fields })
      expect(response.statusCode).toBe(200)
      expect(response.json()).not.toHaveProperty('round')
      expect(response.body).not.toContain('PROPOSAL_PENDING')
      expect(response.body).not.toContain('registered_seq')
      expect(response.body).not.toContain('"receipt"')
    }
  })

  test('小野及網站角色無表權限，小野無兩個入口的執行權限', async () => {
    const fixture = websiteFixture()
    const round = await makeRound(fixture)
    expectReceipts(await sendRound(fixture, round), ['committed'])
    const agent = await connectAsRole(fixture.database, 'ppt_agent')
    await expect(agent.query('SELECT * FROM ppt.checkin_rounds')).rejects.toMatchObject({ code: '42501' })
    await expect(fixture.pool.query('SELECT * FROM ppt.checkin_rounds')).rejects.toMatchObject({ code: '42501' })
    for (const statement of [
      'SELECT ppt.read_checkin_round(NULL, NULL, NULL, NULL)',
      'SELECT ppt.submit_checkin_operation(NULL, NULL, NULL)',
    ]) {
      await expect(agent.query(statement)).rejects.toMatchObject({ code: '42501' })
    }
    const { rows } = await agent.query("SELECT table_name FROM information_schema.views WHERE table_schema = 'ppt_agent'")
    expect(rows.some(row => row.table_name.includes('checkin'))).toBe(false)
  })
})
