import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass, addAgentTask } from '../../db-v2/test-support/agent-fixtures.js'
import { authorizeAgent } from '../../db-v2/test-support/agent.js'
import { batchUndo } from '../../db-v2/test-support/batch-undo.js'
import { confirmationsFor, propose } from '../../db-v2/test-support/confirmations.js'
import { changeRound, createRound, requireRound } from '../../db-v2/test-support/correction-rounds.js'
import { addClass, teacher } from '../../db-v2/test-support/operations.js'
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
import { hashMcpToken } from './tokens.js'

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

  test('作業及多輪訂正逐列續頁，SQL 每頁驗雜湊、有效期、撤銷、授權交集與執行角色', async () => {
    const f = await fixture()
    const { classId, studentId, client, pool, token, call } = f
    const task = createTask(classId, { assignee_ids: [studentId], page_text: '合成頁數' })
    const taskId = task.payload.task_id
    await commitOperation(client, task)
    const target = { classId, taskId, studentId }
    const firstRound = await createRound(client, target)
    await commitOperation(client, changeRound(firstRound, 'cancel', { rev: 1 }, { reverse_effects: false }))
    const nextRound = await createRound(client, target, { due_on: '2026-12-30' })

    const read = extra => call('get_tasks_and_submissions', { limit: 1, ...extra })
    const first = (await read({})).structuredContent
    const next = (await read({ cursor: first.next_cursor })).structuredContent
    expect(first.next_cursor).toEqual(expect.any(String))
    expect(next.next_cursor).toBeNull()
    for (const page of [first, next]) {
      expect(page.tasks_and_submissions).toMatchObject([{
        task_id: taskId, student_id: studentId, task_rev: 1, task_last_op_id: task.op_id,
        task_type: '作業', published_on: '2026-11-21', has_page_text: true, assignee_ids: [studentId],
        rev: 1, last_op_id: task.op_id,
      }])
    }
    const corrections = [first, next].map(page => page.tasks_and_submissions[0].correction)
    expect(corrections).toEqual(expect.arrayContaining([
      { correction_id: firstRound.correctionId, task_id: taskId, student_id: studentId,
        round: 1, status: 'cancelled', due_on: null, rev: 2 },
      { correction_id: nextRound.correctionId, task_id: taskId, student_id: studentId,
        round: 2, status: 'required', due_on: '2026-12-30', rev: 1 },
    ]))

    const hash = hashMcpToken(token)
    const sql = 'SELECT * FROM ppt_agent.mcp_get_schoolwork($1, $2, NULL, NULL, NULL, 10)'
    const tokenOnly = await addClass(client)
    const classOnly = await addClass(client)
    await authorizeAgent(client, classOnly.classId)
    await client.query('UPDATE ppt_web_state.mcp_tokens SET class_ids = array_append(class_ids, $2) WHERE token_hash = $1',
      [hash, tokenOnly.classId])
    expect((await pool.query(sql, [hash, classId])).rows).toHaveLength(2)
    for (const target of [tokenOnly, classOnly]) {
      await expect(pool.query(sql, [hash, target.classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_CLASS_FORBIDDEN' })
    }
    await expect(pool.query(sql, ['0'.repeat(64), classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
    await client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = created_at WHERE token_hash = $1', [hash])
    await expect(pool.query(sql, [hash, classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
    await client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = NULL, revoked_at = now() WHERE token_hash = $1', [hash])
    await expect(pool.query(sql, [hash, classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
    const { rows } = await client.query(`
      SELECT role, has_function_privilege(role, 'ppt_agent.mcp_get_schoolwork(text,text,text,text,text,integer)', 'EXECUTE') AS allowed
      FROM unnest(ARRAY['ppt_web', 'ppt_agent', 'ppt_backup', 'public']) AS roles(role)
    `)
    expect(rows).toEqual([
      { role: 'ppt_web', allowed: true }, { role: 'ppt_agent', allowed: false },
      { role: 'ppt_backup', allowed: false }, { role: 'public', allowed: false },
    ])
  })

  test('作業、批次與寫入的完整回覆遮蔽自由文字，版本衝突與受限分支只回必要資料', async () => {
    const { client, classId, studentId, call } = await fixture()
    const markers = ['合成作業名稱記號', '合成頁碼範圍記號', '合成說明記號', '合成學生姓名記號', '合成批次備註記號']
    const [title, page_text, note, name, batchNote] = markers
    await client.query('UPDATE ppt.students SET name = $1 WHERE class_id = $2 AND student_id = $3', [name, classId, studentId])
    const task = createTask(classId, { title, page_text })
    const taskId = task.payload.task_id
    const require = requireRound({ classId, taskId, studentId }, { note, due_on: '2026-12-30' })
    const correctionId = require.payload.correction_id

    async function checked(name, args) {
      const response = await call(name, args)
      expect(response.isError, response.content[0].text).toBeUndefined()
      for (const marker of markers) expect(JSON.stringify(response)).not.toContain(marker)
      return response.structuredContent
    }

    const submit = ops => checked('submit_operations', { call_id: randomUUID(), note: batchNote, ops: ops.map(entry) })
    const done = await submit([task, require])
    expect(done.receipts).toMatchObject([{ code: 'OK' }, { code: 'OK' }])
    const schoolwork = await checked('get_tasks_and_submissions')
    expect(schoolwork.tasks_and_submissions).toHaveLength(2)
    expect(schoolwork.tasks_and_submissions[0].assignee_ids).toBeNull()
    await checked('get_agent_batches')
    const stale = await submit([
      updateTask(classId, taskId, { due_on: '2026-12-30' }, { rev: 99 }),
      changeRound({ classId, correctionId }, 'set_due', { rev: 99 }, { due_on: '2026-12-31' }),
    ])
    expect(stale.receipts.map(({ code, current }) => ({ code, current }))).toEqual([
      { code: 'STALE_STATE', current: { task_id: taskId, rev: 1, last_op_id: task.op_id,
        value: { status: 'active', due_on: '2026-11-22' } } },
      { code: 'STALE_STATE', current: { correction_id: correctionId, rev: 1, last_op_id: require.op_id,
        value: { status: 'required', round: 1, due_on: '2026-12-30' } } },
    ])
    const blocked = await submit([voidTask(classId, taskId, true)])
    expect(blocked.receipts[0].current).toEqual({ reason: 'reverse_effects' })
    const undone = await submit([batchUndo(classId, done.call_id, 2)])
    expect(undone.receipts).toMatchObject([{ code: 'OK', result: { items: [
      { code: 'OK' }, { code: 'NOT_UNDOABLE' },
    ] } }])
  })
})
