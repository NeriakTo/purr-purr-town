import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass, addAgentTask } from '../../db-v2/test-support/agent-fixtures.js'
import { batchUndo } from '../../db-v2/test-support/batch-undo.js'
import { confirmationsFor, propose } from '../../db-v2/test-support/confirmations.js'
import { changeRound, createRound, requireRound } from '../../db-v2/test-support/correction-rounds.js'
import { teacher } from '../../db-v2/test-support/operations.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { commitOperation, createTask, restoreTask, updateTask, voidTask } from '../../db-v2/test-support/schoolwork.js'
import { setStatus } from '../../db-v2/test-support/submissions.js'
import { undo } from '../../db-v2/test-support/undo.js'
import { buildV2App } from '../app.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { createTestSession } from '../test-support/fixtures.js'
import { readJson } from '../test-support/read-json.js'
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

  async function expectBlocked({ client, submit }, op, code, reason) {
    const { receipts } = await submit([op])
    expect(receipts).toMatchObject([{ op_id: op.op_id, status: 'rejected', code }])
    const { rows } = await client.query('SELECT receipt FROM ppt.operations WHERE op_id = $1', [op.op_id])
    expect(rows).toMatchObject([{ receipt: { status: 'rejected', code, current: { reason } } }])
  }

  test.each([
    ['空值', { page_text: null }],
    ['空字串', { page_text: '' }],
    ['整組作業資料省略頁碼', { title: '合成新名稱', task_type: '作業', due_on: '2026-11-24' }],
  ])('MCP 擋下改作業的%s並保存收據，老師仍能送出', async (_, fields) => {
    const f = await fixture()
    const created = createTask(f.classId, { page_text: '合成頁碼' })
    await commitOperation(f.client, created)
    const taskId = created.payload.task_id
    await expectBlocked(f, updateTask(f.classId, taskId, fields), 'SCOPE_FORBIDDEN', 'clears_field')
    await commitOperation(f.client, updateTask(f.classId, taskId, fields))
  })

  test('MCP 擋下要求沖回點數及有待審提議的作廢並保存收據，老師仍能作廢', async () => {
    const f = await fixture()
    const [first] = await addAgentTask(f.client, f)
    const [second] = await addAgentTask(f.client, f)
    await expectBlocked(f, voidTask(f.classId, first.taskId, true), 'SCOPE_FORBIDDEN', 'reverse_effects')
    await commitOperation(f.client, voidTask(f.classId, first.taskId, true))
    await commitOperation(f.client, propose(second, 'on_time'))
    await expectBlocked(f, voidTask(f.classId, second.taskId, false), 'SCOPE_FORBIDDEN', 'proposal_pending')
    expect(await confirmationsFor(f.client, f.classId)).toMatchObject([{ status: 'pending' }])
    await commitOperation(f.client, voidTask(f.classId, second.taskId, false))
    expect(await confirmationsFor(f.client, f.classId)).toMatchObject([{ status: 'superseded' }])
  })

  test('MCP 擋下清空期限及破壞訂正撤銷的期限變更並保存收據，老師仍能改期限', async () => {
    const f = await fixture()
    const [target, other] = await addAgentTask(f.client, f)
    const first = await createRound(f.client, target, { due_on: '2026-12-29' })
    const clear = rev => changeRound(first, 'set_due', { rev }, { due_on: null })
    await expectBlocked(f, clear(1), 'SCOPE_FORBIDDEN', 'clears_field')
    await commitOperation(f.client, clear(1))
    const second = await createRound(f.client, other, { due_on: '2026-12-29' })
    const change = rev => changeRound(second, 'set_due', { rev }, { due_on: '2026-12-30' })
    await expectBlocked(f, change(1), 'UNDO_CONFLICT', 'basis_advance')
    await commitOperation(f.client, change(1))
    const { receipts } = await f.submit([change(2)])
    expect(receipts).toMatchObject([{ code: 'OK' }])
    const { receipts: changed } = await f.submit([
      changeRound(second, 'set_due', { rev: 2 }, { due_on: '2026-12-31' }),
    ])
    expect(changed).toMatchObject([{ code: 'OK' }])
  })

  test('小野只能自撤訂正，混合批次跳過建作業且老師摘要保留可更正結果', async () => {
    const f = await fixture()
    const { client, classId, studentIds, pool, submit } = f
    const teacherApp = buildV2App({ pool })
    onTestFinished(() => teacherApp.close())
    const token = await createTestSession(client, teacher.id)
    const history = async id => {
      const { agent_batches } = await readJson({ app: teacherApp, token, target: f }, 'state')
      return agent_batches.find(batch => batch.batch_id === id).members
    }
    const [target] = await addAgentTask(client, f)
    const teacherRound = await createRound(client, target)
    const ownRound = requireRound({ ...target, studentId: studentIds[1] })
    expect((await submit([ownRound])).receipts).toMatchObject([{ code: 'OK' }])
    expect((await submit([undo(classId, teacherRound.created.op_id), undo(classId, ownRound.op_id)])).receipts)
      .toMatchObject([{ code: 'SCOPE_FORBIDDEN' }, { code: 'OK' }])

    const create = createTask(classId)
    const status = setStatus(target, 'on_time')
    const batch = await submit([status, create])
    expect(batch.receipts).toMatchObject([{ code: 'OK' }, { code: 'OK' }])
    expect(await history(batch.call_id)).toMatchObject([
      { result: 'committed', can_undo: true },
      { result: 'correctable', can_undo: false },
    ])
    expect((await submit([undo(classId, create.op_id)])).receipts).toMatchObject([{ code: 'NOT_UNDOABLE' }])
    expect((await submit([batchUndo(classId, batch.call_id, 2)])).receipts).toMatchObject([{
      code: 'OK', result: { items: [
        { code: 'NOT_UNDOABLE', target_op_id: create.op_id }, { code: 'OK', target_op_id: status.op_id },
      ] },
    }])
    expect(await history(batch.call_id)).toMatchObject([
      { result: 'undone', can_undo: false },
      { result: 'correctable', can_undo: false },
    ])
  })
})
