import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openWebTestDatabase } from '../v2/test-support/database.js'
import { runTokenCommand } from '../v2/mcp/token-cli.js'
import { hashMcpToken } from '../v2/mcp/tokens.js'
import { createMcpTools } from '../v2/mcp/tools.js'
import { addAgentClass } from './test-support/agent-fixtures.js'
import { requireRound, setEnrollment } from './test-support/correction-rounds.js'
import { classSequence, submit } from './test-support/operations.js'
import { commitOperation, createTask } from './test-support/schoolwork.js'
import { describeDatabase } from './test-support/suite.js'

const blocked = ['exempt', 'leave', 'inactive']

describeDatabase('記訂正的繳交資格', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture(states) {
    const { client } = database
    const { classId, studentIds } = await addAgentClass(client, states.length)
    await client.query(`
      UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1
    `, [classId])
    const task = createTask(classId, { title: '合成訂正作業' })
    await commitOperation(client, task)
    const taskId = task.payload.task_id
    for (const [index, state] of states.entries()) {
      const studentId = studentIds[index]
      if (state === 'no_row') {
        await client.query('DELETE FROM ppt.submissions WHERE class_id = $1 AND task_id = $2 AND student_id = $3',
          [classId, taskId, studentId])
      } else if (state === 'transferred' || state === 'archived') {
        await setEnrollment(client, { classId, studentId }, state)
      } else {
        const active = state !== 'inactive'
        await client.query(`
          UPDATE ppt.submissions SET status = $4, assignment_active = $5, basis_rev = $6
          WHERE class_id = $1 AND task_id = $2 AND student_id = $3
        `, [classId, taskId, studentId, active ? state : 'pending', active, active ? 1 : 0])
      }
    }
    return { client, classId, ops: studentIds.map(studentId => requireRound({ classId, taskId, studentId })) }
  }

  async function assertRejected(client, ops, code) {
    const { rows } = await client.query(`
      SELECT status, code, class_seq FROM ppt.operations WHERE op_id = ANY($1::text[]) ORDER BY op_id
    `, [ops.map(op => op.op_id)])
    expect(rows).toEqual(ops.map(() => ({ status: 'rejected', code, class_seq: null })))
    expect((await client.query('SELECT correction_id FROM ppt.corrections WHERE correction_id = ANY($1::text[])',
      [ops.map(op => op.payload.correction_id)])).rows).toEqual([])
  }

  test('老師拒絕免交、請假與未指派，留收據且不寫訂正或推進班級序號', async () => {
    const { client, classId, ops } = await fixture(blocked)
    const before = await classSequence(client, classId)
    const receipts = []
    for (const op of ops) receipts.push(await submit(client, op))
    expect(receipts.map(({ status, code, changes }) => [status, code, changes]))
      .toEqual(ops.map(() => ['rejected', 'INVALID_TRANSITION', []]))
    await assertRejected(client, ops, 'INVALID_TRANSITION')
    expect(await classSequence(client, classId)).toBe(before)
  })

  test('老師可為待收、已收、缺交與歷史缺列記訂正，轉出及封存仍拒絕', async () => {
    const { client, ops } = await fixture([
      'pending', 'on_time', 'late', 'missing', 'makeup', 'unknown', 'no_row', 'transferred', 'archived',
    ])
    const codes = []
    for (const op of ops) codes.push((await submit(client, op)).code)
    expect(codes).toEqual([...Array(7).fill('OK'), 'ENTITY_INACTIVE', 'ENTITY_INACTIVE'])
    await assertRejected(client, ops.slice(7), 'ENTITY_INACTIVE')
  })

  test('小野也拒絕免交、請假與未指派，留收據且不寫訂正', async () => {
    const { client, classId, ops } = await fixture(blocked)
    const pool = database.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成訂正', '--class', classId], value => { token = value })
    const tools = createMcpTools(pool)
    const callId = randomUUID()
    const result = await tools.call(tools.findTool('submit_operations'), {
      hash: hashMcpToken(token), class_ids: [classId],
    }, {
      class_id: classId, call_id: callId,
      ops: ops.map(({ op_id, type, payload }) => ({ op_id, type, payload })),
    }, 1)
    expect(result.structuredContent).toEqual({
      call_id: callId, receipts: ops.map(({ op_id }) => ({
        op_id, status: 'rejected', code: 'INVALID_TRANSITION', class_seq: null, replayed: false,
      })),
    })
    await assertRejected(client, ops, 'INVALID_TRANSITION')
  })
})
