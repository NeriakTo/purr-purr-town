import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { authorizeAgent } from '../db-v2/test-support/agent.js'
import { connectAsRole } from '../db-v2/test-support/roles.js'
import { addEventRule, addSubmission, addTask, setStatus } from '../db-v2/test-support/submissions.js'
import { envelope, sendOps, useOpsFixtures } from './test-support/ops.js'
import { createTestClass } from './test-support/fixtures.js'
import { sendRead } from './test-support/read.js'
import { runTokenCommand } from './mcp/token-cli.js'
import { hashMcpToken } from './mcp/tokens.js'

const requestFor = fixture => async ({ path, bodyText }) => {
  expect(path).toBe('/api/v2/read/checkin-round')
  const response = await sendRead(fixture, 'checkin-round', JSON.parse(bodyText))
  return { kind: 'http', status: response.statusCode, bodyText: response.body }
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('跨機點收讀取契約', () => {
  const fixtureForTest = useOpsFixtures()
  function fixture() {
    const source = fixtureForTest()
    return { ...source, app: source.makeApp({ pool: source.database.createWebsitePool() }) }
  }

  test('以伺服器登錄順序取得輪次，固定 ID 仍可查原輪與實額', async () => {
    const f = fixture()
    const { client, target: { classId, studentIds: [studentId] } } = f
    const taskId = await addTask(client, classId)
    await addSubmission(client, { classId, taskId, studentId })
    await addEventRule(client, classId)
    async function submit(mark, before, device_created_at, rev) {
      const op = { ...setStatus({ classId, taskId, studentId }, mark), expect: { rev } }
      const snapshot = { v: 1, round_id: op.op_id, task_id: taskId, view_date: '2026-11-22',
        title: '測試作業1', device_created_at,
        originals: [{ op_id: op.op_id, student_id: studentId, name: '測試01', seat: 1,
          mark, automatic: false, before, estimated_deduction: 999 }],
        skipped: [{ student_id: '測試02', name: '測試02', seat: 2, reason: 'PROPOSAL_PENDING' }],
      }
      const response = await sendOps(f, envelope(classId, [op], { checkin_round: snapshot }))
      expect(response.statusCode).toBe(200)
      expect(response.json().receipts[0].status).toBe('committed')
      return op.op_id
    }
    const first = await submit('missing', 'pending', '2026-11-22T08:00:00.000Z', 1)
    const second = await submit('leave', 'missing', '2026-11-22T07:00:00.000Z', 2)
    const { fetchCheckinRound } = await import('../../src/revamp/read/checkin-round.js')
    const { selectCheckinRound } = await import('../../src/revamp/checkin-result/round-evidence.js')
    const read = (roundId) => fetchCheckinRound({ send: requestFor(f) }, { classId, taskId, roundId })
    const newest = await read()
    const pinned = await read(first)
    expect(selectCheckinRound(pinned, newest)?.round.roundId).toBe(second)
    expect(pinned).toMatchObject({ kind: 'round', snapshot: { round: { roundId: first,
      rows: [{ opId: first, before: 'pending', estimatedDeduction: 999,
        original: { phase: 'committed', deduction: expect.any(Number) } }],
      skipped: [{ name: '測試02', reason: '學生點收待確認' }],
    } } })
    expect(pinned.snapshot.round.rows[0].original.deduction).not.toBe(999)
  })

  test.each([
    ['合法作業查無輪次', 'empty'],
    ['班內查無作業', 'task_not_found'],
    ['班級無權限', 'class_forbidden'],
  ])('%s 經前端分流為 %s', async (_name, kind) => {
    const f = fixture()
    const classId = kind === 'class_forbidden' ? randomUUID() : f.target.classId
    const taskId = kind === 'empty' ? await addTask(f.client, classId) : randomUUID()
    const { fetchCheckinRound } = await import('../../src/revamp/read/checkin-round.js')
    expect(await fetchCheckinRound({ send: requestFor(f) }, { classId, taskId })).toMatchObject({ kind })
  })
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('遠端原輪復原資格', () => {
  const fixtureForTest = useOpsFixtures()
  async function setup(title = '測試作業1') {
    const source = fixtureForTest()
    const f = { ...source, app: source.makeApp({ pool: source.database.createWebsitePool() }) }
    const { client, teacher } = f
    const { classId, studentIds } = await createTestClass(client, { owner: teacher, students: ['enrolled', 'enrolled'] })
    const taskId = await addTask(client, classId)
    await addEventRule(client, classId)
    const ops = []
    for (const studentId of studentIds) {
      await addSubmission(client, { classId, taskId, studentId })
      ops.push(setStatus({ classId, taskId, studentId }, 'missing'))
    }
    const roundId = ops[0].op_id
    const snapshot = { v: 1, round_id: roundId, task_id: taskId, view_date: '2026-11-22',
      title, device_created_at: '2026-11-22T08:00:00.000Z', skipped: [],
      originals: ops.map((op, index) => ({ op_id: op.op_id, student_id: op.payload.student_id,
        name: '測試0' + (index + 1), seat: index + 1, mark: 'missing', before: 'pending',
        automatic: false, estimated_deduction: 999 })),
    }
    async function send(items, options) {
      const response = await sendOps(f, envelope(classId, items, options))
      expect(response.statusCode).toBe(200)
      return response.json().receipts
    }
    const batch = { checkin_round: snapshot, batch_id: roundId }
    const undo = op => ({ class_id: classId, type: 'op.undo', op_id: randomUUID(),
      payload: { target_op_id: op.op_id } })
    const selection = { class_id: classId, task_id: taskId, round_id: roundId, include_undo_eligibility: true }
    const read = options => sendRead(f, 'checkin-round', selection, options)
    return { f, classId, taskId, ops, send, batch, undo, read, roundId }
  }

  test('小野撤銷原輪一筆後，老師讀取仍可復原其餘列', async () => {
    const title = '合成點收輪次作業'
    const { f, classId, taskId, ops, send, batch, undo, read, roundId } = await setup(title)
    await f.client.query('UPDATE ppt.tasks SET title = $3 WHERE class_id = $1 AND task_id = $2', [classId, taskId, title])
    await f.client.query(
      "UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [classId],
    )
    expect((await send(ops, batch)).map(item => item.status)).toEqual(['committed', 'committed'])
    await authorizeAgent(f.client, classId)
    const pool = f.database.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成點收撤銷', '--class', classId], value => { token = value })
    const { class_id: _classId, ...entry } = undo(ops[0])
    const { rows: [{ result }] } = await pool.query('SELECT ppt_agent.mcp_submit_operations($1,$2,$3,NULL,$4) AS result',
      [hashMcpToken(token), classId, randomUUID(), JSON.stringify([entry])])
    expect(result.receipts[0]).toMatchObject({ code: 'OK', result: {
      target_type: 'submission.set_status', cancelled_proposal_count: 0,
      reversal_amounts: [{ student_id: ops[0].payload.student_id, amount: 5 }],
    } })
    const response = await read()
    expect(response.statusCode).toBe(200)
    const { decodeCheckinRound } = await import('../../src/revamp/read/checkin-round.js')
    const { buildCheckinResult, planResultConfirmation } = await import('../../src/revamp/checkin-result/result-model.js')
    const decoded = decodeCheckinRound({ kind: 'http', status: response.statusCode, bodyText: response.body },
      { classId, taskId, roundId })
    expect(decoded).toMatchObject({ kind: 'round', snapshot: { round: { rows: [
      { opId: ops[0].op_id, undoCode: 'ALREADY_UNDONE', undo: { phase: 'committed', deduction: 5 } },
      { opId: ops[1].op_id, undoCode: 'OK' },
    ] } } })
    const model = buildCheckinResult(decoded.snapshot.round, { remote: true })
    expect(model.buckets).toMatchObject({ undone: 1 })
    expect(planResultConfirmation(model)).toEqual({ restore: [ops[1].op_id], abandon: [], uncommitted: [] })
  })

  test('正式回應直通前端，未到達的原筆不可復原，兩台競送只退一次', async () => {
    const { f, classId, taskId, ops: [first, unseen], send, batch, undo, read, roundId } = await setup()
    expect((await send([first], batch))[0].status).toBe('committed')
    const response = await read()
    expect(response.json().undo_eligibility).toEqual([
      { op_id: first.op_id, code: 'OK' },
      { op_id: unseen.op_id, code: 'NOT_FOUND' },
    ])
    const { decodeCheckinRound } = await import('../../src/revamp/read/checkin-round.js')
    const { buildCheckinResult, planResultConfirmation } = await import('../../src/revamp/checkin-result/result-model.js')
    const build = ({ body, statusCode }) => {
      const { snapshot } = decodeCheckinRound({ kind: 'http', status: statusCode, bodyText: body }, { classId, taskId, roundId })
      return buildCheckinResult(snapshot.round, { remote: true })
    }
    const model = build(response)
    expect(model.canOpenConfirm).toBe(true)
    expect(planResultConfirmation(model)).toEqual({ restore: [first.op_id], abandon: [], uncommitted: [] })
    const forged = response.json()
    forged.undo_eligibility[1].code = 'OK'
    expect(decodeCheckinRound({ kind: 'http', status: 200, bodyText: JSON.stringify(forged) },
      { classId, taskId, roundId })).toMatchObject({ kind: 'invalid_response' })
    const outcomes = (await Promise.all([send([undo(first)]), send([undo(first)])])).flat()
    expect(outcomes.map(item => item.code).sort()).toEqual(['ALREADY_UNDONE', 'OK'])
    expect(outcomes.find(item => item.code === 'OK').result.effects_reversed)
      .toEqual([expect.objectContaining({ effective_amount: -5 })])
    const after = await read()
    expect(after.json().undo_eligibility[0]).toEqual({ op_id: first.op_id, code: 'ALREADY_UNDONE' })
    expect(build(after)).toMatchObject({ canOpenConfirm: false, buckets: { undone: 1 } })
    const unauthenticated = await read({ token: null })
    expect(unauthenticated.statusCode).toBe(401)
    expect(unauthenticated.json()).not.toHaveProperty('undo_eligibility')
    const agent = await connectAsRole(f.database, 'ppt_agent')
    await expect(agent.query('SELECT ppt.read_checkin_round($1,$2,$3,$4)', [classId, taskId, roundId, f.teacher]))
      .rejects.toMatchObject({ code: '42501' })
  })

  test.each([
    ['護照後改', 'UNDO_CONFLICT'],
    ['學生轉出', 'ENTITY_INACTIVE'],
    ['作業作廢', 'ENTITY_INACTIVE'],
  ])('%s 的預檢與送出重驗結果一致', async (change, code) => {
    const { f, classId, taskId, ops, send, batch, undo, read } = await setup()
    expect((await send(ops, batch)).map(item => item.status)).toEqual(ops.map(() => 'committed'))
    const [first, second] = ops
    const studentId = first.payload.student_id
    if (change === '護照後改') {
      expect((await send([setStatus({ classId, taskId, studentId }, 'leave', { rev: 2 })]))[0].status).toBe('committed')
    } else if (change === '學生轉出') {
      await f.client.query("UPDATE ppt.students SET enrollment_status = 'transferred' WHERE class_id = $1 AND student_id = $2",
        [classId, studentId])
    } else {
      await f.client.query('UPDATE ppt.tasks SET voided = true WHERE class_id = $1 AND task_id = $2', [classId, taskId])
    }
    const secondCode = change === '作業作廢' ? code : 'OK'
    expect((await read()).json().undo_eligibility).toEqual([
      { op_id: first.op_id, code }, { op_id: second.op_id, code: secondCode },
    ])
    const results = await Promise.all([first, second].map(op => send([undo(op)])))
    expect(results.flat().map(item => item.code)).toEqual([code, secondCode])
  })
})
