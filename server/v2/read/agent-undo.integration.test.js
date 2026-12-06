import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { authorizeAgent } from '../../db-v2/test-support/agent.js'
import { adjustment } from '../../db-v2/test-support/operations.js'
import { createTask } from '../../db-v2/test-support/schoolwork.js'
import { setStatus } from '../../db-v2/test-support/submissions.js'
import { buildMcpApp } from '../mcp/endpoint.js'
import { runTokenCommand } from '../mcp/token-cli.js'
import { commitReadOperation } from '../test-support/read-entities.js'
import { readJson } from '../test-support/read-json.js'
import { useReadFixtures } from '../test-support/read.js'

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野代記與老師撤銷的伺服器整合', () => {
  const fixture = useReadFixtures()

  test('MCP 代記點收與加分，老師讀到批次後整批撤銷並回復狀態', async () => {
    const context = fixture()
    const { client, pool, target, teacher } = context
    const { classId } = target
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date())
    const task = createTask(classId, { published_on: today, due_on: today })
    await commitReadOperation(client, task, teacher)
    const student = { ...target, taskId: task.payload.task_id }
    await authorizeAgent(client, classId)
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成撤銷測試', '--class', classId, '--expires-days', '1'],
      value => { token = value })

    const mcp = buildMcpApp({ pool })
    const call_id = randomUUID()
    const ops = [setStatus(student, 'on_time'), adjustment(student, 12)]
    try {
      const address = await mcp.listen({ host: '127.0.0.1', port: 0 })
      const response = await fetch(address + '/mcp', {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'submit_operations',
          arguments: { class_id: classId, call_id, ops: ops.map(({ op_id, type, payload, expect }) =>
            ({ op_id, type, payload, ...(expect && { expect }) })) },
        } }),
      })
      expect(response.status).toBe(200)
      const { result } = await response.json()
      expect(result?.structuredContent?.receipts.map(receipt => receipt.code)).toEqual(['OK', 'OK'])
    } finally {
      await mcp.close()
    }

    const timed = { ...context, app: context.makeApp({ clock: () => new Date() }) }
    const before = await readJson(timed, 'state')
    const [batch] = before.agent_batches
    expect(batch).toMatchObject({ batch_id: call_id, op_count: 2, undone: false,
      members: ops.map(op => ({ op_id: op.op_id, type: op.type, can_undo: true, result: 'committed' })) })
    const status = rows => rows.find(row => row.entity === 'submission').value.status
    const balance = rows => rows.find(row => row.entity === 'account').value.balance
    expect(status(before.rows)).toBe('on_time')
    expect(balance(before.rows)).toBe(12)

    const response = await timed.app.inject({ method: 'POST', url: '/api/v2/ops',
      headers: { authorization: 'Bearer ' + context.token },
      payload: { v: 1, class_id: classId, ops: [{
        op_id: randomUUID(), class_id: classId, type: 'batch.undo',
        payload: { batch_id: batch.batch_id, expect_op_count: batch.op_count },
      }] } })
    expect(response.statusCode).toBe(200)
    expect(response.json().receipts).toMatchObject([{ status: 'committed', result: {
      items: [{ outcome: 'undone' }, { outcome: 'undone' }],
    } }])
    const after = await readJson(timed, 'state')
    expect(status(after.rows)).toBe('pending')
    expect(balance(after.rows)).toBe(0)
    expect(after.agent_batches).toMatchObject([{ undone: true,
      members: ops.map(op => ({ op_id: op.op_id, result: 'undone', can_undo: false })) }])
  })
})
