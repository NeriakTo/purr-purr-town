import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass, addAgentTask } from '../../db-v2/test-support/agent-fixtures.js'
import { changeRound, requireRound } from '../../db-v2/test-support/correction-rounds.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { createTask, restoreTask, updateTask, voidTask } from '../../db-v2/test-support/schoolwork.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'

const entry = ({ op_id, type, payload, expect }) => ({
  op_id, type, payload, ...(expect && { expect }),
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野作業與訂正', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture(count = 2) {
    const { client } = database
    const target = await addAgentClass(client, count)
    const pool = database.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成作業訂正', '--class', target.classId], value => { token = value })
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
      const body = response.json()
      expect(body.error).toBeUndefined()
      return body.result
    }

    async function submit(ops, extra = {}) {
      const result = await call('submit_operations', { call_id: randomUUID(), ops: ops.map(entry), ...extra })
      expect(result.isError, result.content[0].text).toBeUndefined()
      return result.structuredContent
    }

    return { ...target, client, pool, token, call, submit }
  }

  test('十種操作從 MCP 成立，老師專用操作在舊入口仍逐筆拒絕', async () => {
    const { client, classId, studentIds, submit } = await fixture()
    const create = createTask(classId)
    const taskId = create.payload.task_id
    const [first, second] = studentIds.map(studentId => requireRound({ classId, taskId, studentId }))
    const round = op => ({ classId, correctionId: op.payload.correction_id })
    const updated = updateTask(classId, taskId, { due_on: '2026-11-23' })
    const [dueTarget] = await addAgentTask(client, { classId, studentIds })
    const due = requireRound(dueTarget)
    const redo = changeRound(round(second), 'redo', { rev: 2 }, { next_correction_id: randomUUID() })
    const ops = [
      create, updated, voidTask(classId, taskId, false, 2), restoreTask(classId, taskId, 3),
      first, second, changeRound(round(first), 'mark_returned', { rev: 1 }),
      changeRound(round(first), 'confirm', { rev: 2 }),
      changeRound(round(second), 'mark_returned', { rev: 1 }), redo,
      changeRound({ classId, correctionId: redo.payload.next_correction_id }, 'cancel', { rev: 1 }, { reverse_effects: false }),
      due, changeRound(round(due), 'set_due', { rev: 1 }, { due_on: null }),
    ]
    const oldEntries = ops.filter(op => !['correction.require', 'correction.mark_returned'].includes(op.type))
      .map(op => ({ ...entry(op), op_id: randomUUID() }))
    const legacy = await agentSubmitAs(client, classId, oldEntries)
    expect(legacy.receipts.map(({ code }) => code)).toEqual(oldEntries.map(() => 'FORBIDDEN_ROLE'))
    const { receipts } = await submit(ops)
    expect(receipts.map(({ code }) => code)).toEqual(ops.map(() => 'OK'))
  })
})
