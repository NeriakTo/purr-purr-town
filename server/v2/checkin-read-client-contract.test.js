import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { addEventRule, addSubmission, addTask, setStatus } from '../db-v2/test-support/submissions.js'
import { envelope, sendOps, useOpsFixtures } from './test-support/ops.js'
import { sendRead } from './test-support/read.js'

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
