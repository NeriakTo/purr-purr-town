import { describe, expect, test } from 'vitest'
import { addAgentClass, addAgentTask, addManualRule, agentApplyRule, agentCallRow } from '../db-v2/test-support/agent-fixtures.js'
import { holdAgentBatch } from '../db-v2/test-support/agent-held.js'
import { agentSubmit } from '../db-v2/test-support/agent.js'
import { batchUndo, ruleBatch } from '../db-v2/test-support/batch-undo.js'
import { changeRound, createRound } from '../db-v2/test-support/correction-rounds.js'
import { submit, teacher } from '../db-v2/test-support/operations.js'
import { markSubmission } from '../db-v2/test-support/submission-flow.js'
import { correct } from '../db-v2/test-support/transactions.js'
import { setStatus } from '../db-v2/test-support/submissions.js'
import { undo } from '../db-v2/test-support/undo.js'
import { createTestSession } from './test-support/fixtures.js'
import { commitReadOperation } from './test-support/read-entities.js'
import { readJson } from './test-support/read-json.js'
import { useReadFixtures } from './test-support/read.js'

async function agentContext(context, count) {
  const target = await addAgentClass(context.client, count)
  const token = await createTestSession(context.client, teacher.id, { expiresAt: new Date('2027-02-01') })
  return { ...context, target, teacher, token }
}

function stampBatch(client, callId, instant = '2026-11-22T06:00:00Z') {
  return client.query('UPDATE ppt.agent_calls SET created_at = $2 WHERE call_id = $1', [callId, instant])
}

async function readBatch(context, callId) {
  const { agent_batches: batches } = await readJson(context, 'state')
  const batch = batches.find(row => row.batch_id === callId)
  expect(batch).toBeDefined()
  return batch
}

async function verifyBatchCount(context, callId, count) {
  const { client, target } = context
  const row = await readBatch(context, callId)
  expect(row.op_count).toBe(count)
  const wrong = count > 1 ? [count + 1, count - 1] : [count + 1]
  for (const expected of wrong) {
    expect(await submit(client, batchUndo(target.classId, callId, expected), teacher)).toMatchObject({
      status: 'rejected', code: 'STALE_STATE', current: { op_count: row.op_count },
    })
  }
  if (count > 0) {
    const receipt = await commitReadOperation(client, batchUndo(target.classId, callId, row.op_count), teacher)
    expect(receipt.result.batch.op_count).toBe(count)
  }
  return row
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野批次與整批撤銷一致', () => {
  const fixture = useReadFixtures()

  test('暫緩、退回與全拒絕的批次均為零，和 OP-51 相同', async () => {
    const context = await agentContext(fixture(), 6)
    const { client, target } = context
    const students = await addAgentTask(client, target, -5)
    const { batch, reject } = await holdAgentBatch(client, target.classId, students.map(row => setStatus(row, 'missing')))
    await stampBatch(client, batch.call_id)
    expect(await verifyBatchCount(context, batch.call_id, 0)).toMatchObject({
      pending_held: true, seats: [], held_ops: expect.any(Array), undone: false,
    })
    await commitReadOperation(client, reject(), teacher)
    expect(await verifyBatchCount(context, batch.call_id, 0)).toMatchObject({ pending_held: false, held_ops: null })
    const denied = await agentSubmit(client, target.classId, [setStatus(students[0], 'missing', { rev: 8 })])
    expect(denied.receipts[0].status).toBe('rejected')
    await stampBatch(client, denied.call_id)
    await verifyBatchCount(context, denied.call_id, 0)
  })

  test('同值與小野自行撤銷納入筆數，重送與拒絕排除，座號去重排序，撤銷後標記', async () => {
    const context = await agentContext(fixture(), 2)
    const { client, target } = context
    const original = await ruleBatch(client, 1, target)
    const [, student] = await addAgentTask(client, target, -5)
    const first = setStatus(student, 'missing')
    const noop = setStatus(student, 'missing', { rev: 2 })
    const denial = setStatus(student, 'pending', { rev: 9 })
    const selfUndo = undo(target.classId, original.ops[0].op_id)
    const note = '測試同值與自行撤銷批次'
    const batch = await agentSubmit(client, target.classId, [original.ops[0], first, noop, denial, selfUndo], undefined, note)
    expect(batch.receipts.map(row => row.status)).toEqual(['committed', 'committed', 'committed', 'rejected', 'committed'])
    expect(batch.receipts[0].replayed).toBe(true)
    expect(batch.receipts[2].result.noop).toBe(true)
    await stampBatch(client, batch.call_id)
    const row = await verifyBatchCount(context, batch.call_id, 3)
    expect(row).toEqual({
      effective_at: expect.any(String), members: expect.any(Array),
      batch_id: batch.call_id, created_at: expect.any(String), note, op_count: 3,
      seats: [1, 2], pending_held: false, held_ops: null, undone: false,
    })
    expect((await readBatch(context, batch.call_id)).members?.at(-1)).toMatchObject({
      op_id: selfUndo.op_id, result: 'correctable', can_undo: false,
    })
    expect(new Date(row.created_at)).toEqual(new Date('2026-11-22T06:00:00Z'))
    expect((await readBatch(context, batch.call_id)).undone).toBe(true)
  })

  test('已確認暫緩批次仍是原批次，成立筆數與 OP-51 相同', async () => {
    const context = await agentContext(fixture(), 6)
    const { client, target } = context
    const students = await addAgentTask(client, target, -5)
    const held = await holdAgentBatch(client, target.classId, students.map(row => setStatus(row, 'missing')))
    await stampBatch(client, held.batch.call_id)
    await commitReadOperation(client, held.approve(), teacher)
    expect(await verifyBatchCount(context, held.batch.call_id, 6)).toMatchObject({
      seats: [1, 2, 3, 4, 5, 6], pending_held: false, held_ops: null,
    })
  })

  test('超過七天的批次排除，仍待確認的帶原始 held_ops，批次由新到舊', async () => {
    const context = await agentContext(fixture(), 6)
    const { client, target } = context
    const old = await ruleBatch(client, 1, target)
    const students = await addAgentTask(client, target, -5)
    const held = await holdAgentBatch(client, target.classId, students.map(row => setStatus(row, 'missing')))
    const { classId } = target
    const recent = await agentSubmit(client, classId, [setStatus(students[0], 'missing', { rev: 9 })])
    const future = await agentSubmit(client, classId, [setStatus(students[1], 'missing', { rev: 9 })])
    await stampBatch(client, old.batch.call_id, '2026-11-14T08:00:00Z')
    await stampBatch(client, held.batch.call_id, '2026-11-14T08:00:00Z')
    await stampBatch(client, recent.call_id, '2026-11-21T08:00:00Z')
    await stampBatch(client, future.call_id, '2026-11-22T08:00:01Z')
    const { held_inputs } = await agentCallRow(client, held.batch.call_id)
    const { agent_batches: batches } = await readJson(context, 'state')
    expect(batches.map(row => row.batch_id)).toEqual([recent.call_id, held.batch.call_id])
    expect(batches[1]).toMatchObject({ pending_held: true, held_ops: held_inputs })
  })

  test('依本批新成立成員的最晚時間排序，沒有成立者用呼叫時間', async () => {
    const context = await agentContext(fixture(), 6)
    const { client, target } = context
    const students = await addAgentTask(client, target, -5)
    const held = await holdAgentBatch(client, target.classId, students.map(row => setStatus(row, 'missing')))
    await stampBatch(client, held.batch.call_id, '2026-11-21T06:00:00Z')
    await commitReadOperation(client, held.approve(), teacher)
    await client.query(`UPDATE ppt.operations SET committed_at = CASE
      WHEN op_id = $2 THEN '2026-11-22T07:30:00Z'::timestamptz
      ELSE '2026-11-22T07:00:00Z'::timestamptz END
      WHERE batch_id = $1 AND status = 'committed'`, [held.batch.call_id, held.batch.receipts[0].op_id])
    const denied = await agentSubmit(client, target.classId, [setStatus(students[0], 'missing', { rev: 9 })])
    await stampBatch(client, denied.call_id)
    const { agent_batches: batches } = await readJson(context, 'state')
    expect(batches.map(batch => batch.batch_id)).toEqual([held.batch.call_id, denied.call_id])
    expect(batches.map(batch => new Date(batch.effective_at).toISOString())).toEqual([
      '2026-11-22T07:30:00.000Z', '2026-11-22T06:00:00.000Z',
    ])
  })

  test('八天前提出的暫緩批次在今天放行後，依成立時間排在舊批次前', async () => {
    const context = await agentContext(fixture(), 1)
    const { client, target } = context
    const rule = await addManualRule(client, target.classId, 201)
    const held = await holdAgentBatch(client, target.classId, [agentApplyRule(target, rule)])
    const old = await ruleBatch(client, 1, target)
    const recent = await ruleBatch(client, 1, target)
    for (const call of [held.batch, old.batch]) {
      await stampBatch(client, call.call_id, '2026-11-14T06:00:00Z')
    }
    await stampBatch(client, recent.batch.call_id)
    await commitReadOperation(client, held.approve(), teacher)
    for (const [batch, time] of [[held.batch, '2026-11-22T07:30:00Z'], [old.batch, '2026-11-14T06:00:00Z'],
      [recent.batch, '2026-11-22T06:00:00Z']]) {
      await client.query('UPDATE ppt.operations SET committed_at = $2 WHERE batch_id = $1 AND status = \'committed\'',
        [batch.call_id, time])
    }
    const { agent_batches: batches } = await readJson(context, 'state')
    expect(batches.map(batch => batch.batch_id)).toEqual([held.batch.call_id, recent.batch.call_id])
    expect(batches[0]).toMatchObject({ op_count: 1, pending_held: false })
    expect(new Date(batches[0].effective_at).toISOString()).toBe('2026-11-22T07:30:00.000Z')
  })

  test('逐筆投影保留未成立、原先撤銷、這次撤銷與兩種手動變更', async () => {
    const context = await agentContext(fixture(), 4)
    const { client, target } = context
    const students = await addAgentTask(client, target)
    const rule = await addManualRule(client, target.classId)
    const ops = [
      setStatus(students[0], 'on_time'),
      agentApplyRule(students[1], rule),
      setStatus(students[2], 'on_time'),
      setStatus(students[3], 'on_time'),
      setStatus(students[3], 'missing', { rev: 9 }),
    ]
    const batch = await agentSubmit(client, target.classId, ops)
    expect(batch.receipts.map(receipt => receipt.status)).toEqual([
      'committed', 'committed', 'committed', 'committed', 'rejected',
    ])
    await stampBatch(client, batch.call_id)
    await markSubmission(client, students[0], 'late', 2)
    await commitReadOperation(client, correct(target.classId, batch.receipts[1].result.transactions[0], 5, 2), teacher)
    await commitReadOperation(client, undo(target.classId, ops[2].op_id), teacher)
    await verifyBatchCount(context, batch.call_id, 4)
    const { members, undone } = await readBatch(context, batch.call_id)
    expect(undone).toBe(true)
    expect(members).toMatchObject([
      { op_id: ops[0].op_id, result: 'changed', current_status: 'late', can_undo: false },
      { op_id: ops[1].op_id, result: 'changed', point_changes: [{ original_amount: 5, amount: 2, current_amount: 0 }], can_undo: false },
      { op_id: ops[2].op_id, result: 'previously_undone', can_undo: false },
      { op_id: ops[3].op_id, result: 'undone', can_undo: false },
      { op_id: ops[4].op_id, result: 'not_committed', can_undo: false },
    ])
  })

  test('小野標記訂正退回由訂正列找出座號，單筆批次筆數與 OP-51 相同', async () => {
    const context = await agentContext(fixture(), 2)
    const { client, target } = context
    const [, student] = await addAgentTask(client, target)
    const round = await createRound(client, student)
    const op = changeRound(round, 'mark_returned', { rev: 1 })
    const batch = await agentSubmit(client, target.classId, [op])
    expect(batch.receipts[0].status).toBe('committed')
    await stampBatch(client, batch.call_id)
    expect(await verifyBatchCount(context, batch.call_id, 1)).toMatchObject({ seats: [2] })
  })
})
