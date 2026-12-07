import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass, addAgentTask } from '../../db-v2/test-support/agent-fixtures.js'
import { addImportedEffect } from '../../db-v2/test-support/legacy-effects.js'
import { actionLabel } from '../../../src/revamp/village-history/agent-history-model.js'
import { authorizeAgent } from '../../db-v2/test-support/agent.js'
import { batchUndo } from '../../db-v2/test-support/batch-undo.js'
import { confirm, confirmationsFor, propose } from '../../db-v2/test-support/confirmations.js'
import { changeRound, createRound, requireRound } from '../../db-v2/test-support/correction-rounds.js'
import { addClass, adjustment, teacher } from '../../db-v2/test-support/operations.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { commitOperation, createTask, restoreTask, saveRule, updateTask, voidTask } from '../../db-v2/test-support/schoolwork.js'
import { assignTask, balanceOf } from '../../db-v2/test-support/submission-flow.js'
import { setStatus, submissionRow } from '../../db-v2/test-support/submissions.js'
import { addLegacyTransaction } from '../../db-v2/test-support/transactions.js'
import { undo } from '../../db-v2/test-support/undo.js'
import { buildV2App } from '../app.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { createTestSession } from '../test-support/fixtures.js'
import { readJson } from '../test-support/read-json.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'
import { createMcpTools } from './tools.js'

const entry = ({ op_id, type, payload, expect }) => ({
  op_id, type, payload, ...(expect && { expect }),
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野作業與訂正', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture(count = 2, useHttp = false) {
    const { client } = database
    const target = await addAgentClass(client, count)
    await client.query(`
      UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1
    `, [target.classId])
    const pool = database.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成作業訂正', '--class', target.classId], value => { token = value })
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())
    const origin = useHttp ? await app.listen({ host: '127.0.0.1', port: 0 }) : null

    async function call(name, args = {}) {
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
      const payload = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name, arguments: { class_id: target.classId, ...args },
      } }
      const response = origin
        ? await fetch(origin + '/mcp', { method: 'POST', headers, body: JSON.stringify(payload) })
        : await app.inject({ method: 'POST', url: '/mcp', headers, payload })
      expect(response.status ?? response.statusCode).toBe(200)
      const body = await response.json()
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

  async function teacherHistory(f) {
    const app = buildV2App({ pool: f.pool })
    onTestFinished(() => app.close())
    const token = await createTestSession(f.client, teacher.id)
    return async callId => {
      const { agent_batches } = await readJson({ app, token, target: f }, 'state')
      return agent_batches.find(batch => batch.batch_id === callId).members
    }
  }

  test('小野撤銷老師的繳交、訂正與學生點收，回覆只帶類型、差額與取消數', async () => {
    const f = await fixture(3)
    const { classId, client } = f
    const [first, second, third] = await addAgentTask(client, f, -5)
    await client.query("UPDATE ppt.tasks SET title = '合成撤銷作業' WHERE class_id = $1 AND task_id = $2", [classId, first.taskId])
    const missing = await commitOperation(client, setStatus(first, 'missing'))
    const round = await createRound(client, second, { note: '合成訂正備註' })
    const proposed = await commitOperation(client, propose(third, 'missing'))
    const confirmed = await commitOperation(client, confirm(classId, proposed.changes[0].key.confirmation_id))
    const { receipts } = await f.submit([missing, round.created, confirmed].map(op => undo(classId, op.op_id)))
    expect(receipts.map(({ status, code, result }) => ({ status, code, result }))).toEqual([
      { status: 'committed', code: 'OK', result: {
        target_type: 'submission.set_status', reversal_amounts: [{ student_id: first.studentId, amount: 5 }], cancelled_proposal_count: 0,
      } },
      { status: 'committed', code: 'OK', result: {
        target_type: 'correction.require', reversal_amounts: [], cancelled_proposal_count: 0,
      } },
      { status: 'committed', code: 'OK', result: {
        target_type: 'confirmation.confirm', reversal_amounts: [{ student_id: third.studentId, amount: 5 }], cancelled_proposal_count: 0,
      } },
    ])
    expect(await submissionRow(client, first)).toMatchObject({ status: 'pending' })
    expect(await submissionRow(client, third)).toMatchObject({ status: 'pending' })
    expect(await balanceOf(client, first)).toBe(0)
    expect(await balanceOf(client, third)).toBe(0)
  })

  test('老師摘要列出老師及小野的撤銷目標，並從確認記錄找學生', async () => {
    const f = await fixture(3)
    const { classId, client } = f
    const app = buildV2App({ pool: f.pool })
    onTestFinished(() => app.close())
    const token = await createTestSession(client, teacher.id)
    const [first, second, third] = await addAgentTask(client, f)
    await client.query("UPDATE ppt.tasks SET title = '合成點收摘要作業' WHERE class_id = $1 AND task_id = $2", [classId, first.taskId])
    const teacherPoints = await commitOperation(client, adjustment(first, 5))
    const own = adjustment(second, 10)
    expect((await f.submit([own])).receipts[0].code).toBe('OK')
    const proposed = await commitOperation(client, propose(third, 'on_time'))
    const confirmed = await commitOperation(client, confirm(classId, proposed.changes[0].key.confirmation_id))
    const undone = await f.submit([teacherPoints, own, confirmed].map(op => undo(classId, op.op_id)))
    expect(undone.receipts.map(receipt => receipt.code)).toEqual(['OK', 'OK', 'OK'])
    const { agent_batches } = await readJson({ app, token, target: f }, 'state')
    const summary = agent_batches.find(batch => batch.batch_id === undone.call_id)
    expect(summary).toMatchObject({ seats: [1, 2, 3], op_count: 3 })
    expect(summary.members.map(member => member.undo_targets)).toEqual([
      [{ op_id: teacherPoints.op_id, type: 'points.adjust', by: 'teacher',
        student: { id: first.studentId, seat: 1, name: '測試01' }, amount: 5, status: null }],
      [{ op_id: own.op_id, type: 'points.adjust', by: 'agent',
        student: { id: second.studentId, seat: 2, name: '測試02' }, amount: 10, status: null }],
      [{ op_id: confirmed.op_id, type: 'confirmation.confirm', by: 'teacher',
        student: { id: third.studentId, seat: 3, name: '測試03' }, amount: null, status: null }],
    ])
  })

  test('小野撤銷老師改過基準的點收，仍只收到基準衝突原因', async () => {
    const f = await fixture()
    const target = await assignTask(f.client, f, { title: '合成點收基準作業' })
    const mark = await commitOperation(f.client, setStatus(target, 'missing'))
    await commitOperation(f.client, setStatus(target, 'on_time', { rev: 2 }))
    const { receipts: [{ status, code, current }] } = await f.submit([undo(f.classId, mark.op_id)])
    expect({ status, code, current }).toEqual({
      status: 'rejected', code: 'UNDO_CONFLICT', current: { reason: 'basis_changed' },
    })
  })

  test.each([
    ['空值', { page_text: null }, null],
    ['空字串', { page_text: '' }, ''],
    ['整組作業資料省略頁碼', { title: '合成新名稱', task_type: '作業', due_on: '2026-11-24' }, '合成頁碼'],
  ])('MCP 改作業的%s成立且摘要保留實際差異，老師仍能送出', async (_, fields, pageAfter) => {
    const f = await fixture()
    const history = await teacherHistory(f)
    const created = createTask(f.classId, { title: '合成作業', page_text: '合成頁碼' })
    await commitOperation(f.client, created)
    const taskId = created.payload.task_id
    const edited = await f.submit([updateTask(f.classId, taskId, fields)])
    expect(edited.receipts).toMatchObject([{ status: 'committed', code: 'OK' }])
    const [member] = await history(edited.call_id)
    expect(member.changes.filter(change => change.field === 'page_text')).toEqual(
      Object.hasOwn(fields, 'page_text') ? [{ field: 'page_text', before: '合成頁碼', after: pageAfter }] : [],
    )
    const { rows } = await f.client.query('SELECT page_text FROM ppt.tasks WHERE class_id = $1 AND task_id = $2',
      [f.classId, taskId])
    expect(rows).toEqual([{ page_text: pageAfter }])
    const teacherTask = createTask(f.classId, { title: '合成老師作業', page_text: '合成頁碼' })
    await commitOperation(f.client, teacherTask)
    await commitOperation(f.client, updateTask(f.classId, teacherTask.payload.task_id, fields))
  })

  test.each([true, false])('MCP 作廢（沖回點數 %s）成立，老師仍能作廢', async reverseEffects => {
    const f = await fixture()
    await commitOperation(f.client, saveRule(f.classId, {
      name: '合成缺交規則', kind: 'event', event: 'submission.missing', amount: -5,
    }))
    const target = await assignTask(f.client, f, { title: '合成小野作廢作業' })
    const prepare = member => commitOperation(f.client, reverseEffects ? setStatus(member, 'missing') : propose(member, 'on_time'))
    await prepare(target)
    if (reverseEffects) expect(await balanceOf(f.client, target)).toBe(-5)
    else expect(await confirmationsFor(f.client, f.classId)).toMatchObject([{ status: 'pending' }])
    const result = await f.submit([voidTask(f.classId, target.taskId, reverseEffects)])
    expect(result.receipts).toMatchObject([{ status: 'committed', code: 'OK' }])
    if (reverseEffects) expect(await balanceOf(f.client, target)).toBe(0)
    else expect(await confirmationsFor(f.client, f.classId)).toMatchObject([{ status: 'superseded' }])

    const teacherTarget = await assignTask(f.client, f, { title: '合成老師作廢作業' })
    await prepare(teacherTarget)
    await commitOperation(f.client, voidTask(f.classId, teacherTarget.taskId, reverseEffects))
  })

  test.each([null, '2026-12-30'])('MCP 改訂正期限為 %s 成立並推進基準，老師仍能改期限', async due_on => {
    const f = await fixture()
    const history = await teacherHistory(f)
    const target = await assignTask(f.client, f, { title: '合成改期限作業' })
    const other = { ...target, studentId: f.studentIds[1] }
    const initialDue = '2026-12-29'
    const op = requireRound(target, { due_on: initialDue })
    const required = await f.submit([op])
    expect(required.receipts).toMatchObject([{ code: 'OK' }])
    const round = { ...target, correctionId: op.payload.correction_id }
    const changed = await f.submit([changeRound(round, 'set_due', { rev: 1 }, { due_on })])
    expect(changed.receipts).toMatchObject([{ status: 'committed', code: 'OK' }])
    expect(await history(changed.call_id)).toMatchObject([{
      changes: [{ field: 'due_on', before: initialDue, after: due_on }],
    }])
    expect(await history(required.call_id)).toMatchObject([{ result: 'changed', can_undo: false }])

    const teacherRound = await createRound(f.client, other, { due_on: initialDue })
    await commitOperation(f.client, changeRound(teacherRound, 'set_due', { rev: 1 }, { due_on }))
    expect((await f.submit([changeRound(teacherRound, 'set_due', { rev: 2 }, { due_on: '2026-12-31' })])).receipts)
      .toMatchObject([{ code: 'OK' }])
    expect((await f.submit([changeRound(round, 'set_due', { rev: 2 }, { due_on: '2026-12-31' })])).receipts)
      .toMatchObject([{ code: 'OK' }])
  })

  test('小野能撤本班老師與自己的訂正，混合批次跳過建作業且摘要保留可更正結果', async () => {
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
      .toMatchObject([{ status: 'committed', code: 'OK' }, { status: 'committed', code: 'OK' }])
    const { rows } = await client.query('SELECT status FROM ppt.corrections WHERE class_id = $1 AND correction_id = $2',
      [classId, teacherRound.correctionId])
    expect(rows).toEqual([{ status: 'cancelled' }])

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

  test('作業讀取回傳名稱與頁碼，批次與寫入遮蔽自由文字，版本衝突與作廢只回必要資料', async () => {
    const { client, classId, studentId, call } = await fixture()
    const markers = ['合成作業名稱記號', '合成頁碼範圍記號', '合成說明記號', '測試01姓名記號', '合成批次備註記號', '合成規則名稱記號']
    const [title, page_text, note, name, batchNote, ruleName] = markers
    await client.query('UPDATE ppt.students SET name = $1 WHERE class_id = $2 AND student_id = $3', [name, classId, studentId])
    const task = createTask(classId, { title, page_text })
    const taskId = task.payload.task_id
    const require = requireRound({ classId, taskId, studentId }, { note, due_on: '2026-12-30' })
    const correctionId = require.payload.correction_id

    async function checked(name, args, hiddenMarkers = markers) {
      const response = await call(name, args)
      expect(response.isError, response.content[0].text).toBeUndefined()
      const json = JSON.stringify(response)
      for (const marker of hiddenMarkers) expect(json).not.toContain(marker)
      return response.structuredContent
    }

    const submit = ops => checked('submit_operations', { call_id: randomUUID(), note: batchNote, ops: ops.map(entry) })
    const done = await submit([task, require])
    expect(done.receipts).toMatchObject([{ code: 'OK' }, { code: 'OK' }])
    const schoolwork = await checked('get_tasks_and_submissions', {}, [note, name, batchNote])
    expect(schoolwork.tasks_and_submissions).toHaveLength(2)
    expect(schoolwork.tasks_and_submissions[0]).toMatchObject({ assignee_ids: null, title, page_text })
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
    const undone = await submit([batchUndo(classId, done.call_id, 2)])
    expect(undone.receipts).toMatchObject([{ code: 'OK', result: { items: [
      { code: 'OK' }, { code: 'NOT_UNDOABLE' },
    ] } }])
    await commitOperation(client, saveRule(classId, {
      name: ruleName, kind: 'event', event: 'submission.missing', amount: -4,
    }))
    await commitOperation(client, setStatus({ classId, taskId, studentId }, 'missing'))
    const voided = await submit([voidTask(classId, taskId, true)])
    expect(voided.receipts).toMatchObject([{ status: 'committed', code: 'OK' }])
    const { batches } = await checked('get_agent_batches')
    const expected = { reversal_amounts: [{ student_id: studentId, amount: 4 }], cancelled_proposal_count: 0 }
    expect.soft(voided.receipts[0].result).toEqual(expected)
    expect(batches.find(batch => batch.batch_id === voided.call_id).members[0].result).toEqual(expected)
  })

  async function taskWithPointEffects(f) {
    const { client, classId } = f
    const task = createTask(classId, { title: '合成作廢作業' })
    await commitOperation(client, task)
    const taskId = task.payload.task_id
    const [rewarded, penalized, pending] = f.studentIds.map(studentId => ({ classId, taskId, studentId }))
    await commitOperation(client, saveRule(classId, {
      name: '合成訂正獎勵', kind: 'event', event: 'correction.confirmed', amount: 7,
    }))
    await commitOperation(client, saveRule(classId, {
      name: '合成缺交扣分', kind: 'event', event: 'submission.missing', amount: -5,
    }))
    const correction = await createRound(client, rewarded)
    await commitOperation(client, changeRound(correction, 'mark_returned', { rev: 1 }))
    await commitOperation(client, changeRound(correction, 'confirm', { rev: 2 }))
    await commitOperation(client, setStatus(penalized, 'missing'))
    await commitOperation(client, propose(pending, 'on_time'))
    return { taskId, rewarded, penalized, pending }
  }

  test('作廢的 MCP 回覆與批次依學生餘額回傳正負差額及取消提議數', async () => {
    const f = await fixture(3)
    const { taskId, rewarded, penalized, pending } = await taskWithPointEffects(f)
    const targets = [rewarded, penalized, pending]
    const balances = async () => {
      const { rows } = await f.client.query(`
        SELECT account.balance::int AS balance
        FROM unnest($2::text[]) WITH ORDINALITY AS target(student_id, position)
        JOIN ppt.accounts AS account ON account.class_id = $1 AND account.student_id = target.student_id
        ORDER BY target.position
      `, [f.classId, targets.map(({ studentId }) => studentId)])
      return rows.map(({ balance }) => balance)
    }
    const before = await balances()
    expect(before).toEqual([7, -5, 0])
    const op = voidTask(f.classId, taskId, true)
    const voided = await f.submit([op])
    expect(voided.receipts).toMatchObject([{ op_id: op.op_id, status: 'committed', code: 'OK' }])
    const after = await balances()
    expect(after).toEqual([0, 0, 0])
    const reversal_amounts = targets.map(({ studentId }, index) => ({
      student_id: studentId, amount: after[index] - before[index],
    })).filter(({ amount }) => amount !== 0).sort((a, b) => a.student_id.localeCompare(b.student_id))
    const expected = { reversal_amounts, cancelled_proposal_count: 1 }
    expect(await confirmationsFor(f.client, f.classId)).toMatchObject([{ status: 'superseded' }])
    expect.soft(voided.receipts[0].result).toEqual(expected)
    const { structuredContent: { batches } } = await f.call('get_agent_batches')
    expect(batches.find(batch => batch.batch_id === voided.call_id).members[0].result).toEqual(expected)
  })

  test('無連帶變更的作廢在 MCP 回覆與批次保留空清單與零', async () => {
    const f = await fixture()
    const task = createTask(f.classId, { title: '合成無效果作業' })
    await commitOperation(f.client, task)
    const voided = await f.submit([voidTask(f.classId, task.payload.task_id, false)])
    expect(voided.receipts).toMatchObject([{ status: 'committed', code: 'OK' }])
    const expected = { reversal_amounts: [], cancelled_proposal_count: 0 }
    expect.soft(voided.receipts[0].result).toEqual(expected)
    const { structuredContent: { batches } } = await f.call('get_agent_batches')
    expect(batches.find(batch => batch.batch_id === voided.call_id).members[0].result).toEqual(expected)
  })

  test('有舊版小數餘額時，作廢的 MCP 點數差額仍保留精確整數', async () => {
    const f = await fixture()
    const task = createTask(f.classId, { title: '合成舊餘額作業' })
    await commitOperation(f.client, task)
    await addLegacyTransaction(f.client, f, { amount: 2.3 })
    await commitOperation(f.client, saveRule(f.classId, {
      name: '合成缺交規則', kind: 'event', event: 'submission.missing', amount: -2,
    }))
    const taskId = task.payload.task_id
    await commitOperation(f.client, setStatus({ ...f, taskId }, 'missing'))
    const voided = await f.submit([voidTask(f.classId, taskId, true)])
    expect(voided.receipts).toMatchObject([{ status: 'committed', code: 'OK', result: {
      reversal_amounts: [{ student_id: f.studentId, amount: 2 }], cancelled_proposal_count: 0,
    } }])
  })

  test('老師摘要從收據讀作業與訂正的欄位差異，建作業只有新增值', async () => {
    const f = await fixture()
    const { client, classId, studentId, pool, submit } = f
    const task = createTask(classId, { title: '合成作業新稱', page_text: '合成範圍甲', assignee_ids: [studentId] })
    const taskId = task.payload.task_id
    const created = await submit([task])
    const updated = await submit([updateTask(classId, taskId, { due_on: '2026-11-23', page_text: '合成範圍乙' })])
    const round = await createRound(client, { classId, studentId, taskId }, { due_on: '2026-12-28' })
    await commitOperation(client, changeRound(round, 'set_due', { rev: 1 }, { due_on: '2026-12-29' }))
    const due = await submit([changeRound(round, 'set_due', { rev: 2 }, { due_on: '2026-12-30' })])
    expect([...created.receipts, ...updated.receipts, ...due.receipts]).toMatchObject(Array(3).fill({ code: 'OK' }))

    const app = buildV2App({ pool })
    onTestFinished(() => app.close())
    const token = await createTestSession(client, teacher.id)
    const { agent_batches } = await readJson({ app, token, target: f }, 'state')
    const changes = batch => agent_batches.find(row => row.batch_id === batch.call_id).members[0].changes
    expect(changes(created)).toEqual(expect.arrayContaining([
      { field: 'title', after: '合成作業新稱' }, { field: 'page_text', after: '合成範圍甲' },
      { field: 'assignee_ids', after: [studentId] },
    ]))
    expect(changes(created)).toHaveLength(6)
    expect(changes(created).every(change => !Object.hasOwn(change, 'before'))).toBe(true)
    expect(changes(updated)).toEqual(expect.arrayContaining([
      { field: 'page_text', before: '合成範圍甲', after: '合成範圍乙' },
      { field: 'due_on', before: '2026-11-22', after: '2026-11-23' },
    ]))
    expect(changes(updated)).toHaveLength(2)
    expect(changes(due)).toEqual([{ field: 'due_on', before: '2026-12-29', after: '2026-12-30' }])
  })

  test('老師摘要能更正作廢，並讀到點數、提議及舊紀錄與恢復的狀態差異', async () => {
    const f = await fixture(3)
    const history = await teacherHistory(f)
    const { taskId, rewarded, penalized, pending } = await taskWithPointEffects(f)
    await addImportedEffect(f.client, pending)
    const voidOp = voidTask(f.classId, taskId, true)
    const restoreOp = restoreTask(f.classId, taskId)
    const done = await f.submit([voidOp, restoreOp])
    expect(done.receipts).toMatchObject([{ code: 'OK' }, { code: 'OK' }])
    const common = {
      is_new: true, committed: true, result: 'correctable', can_undo: false,
      student: null, task_title: '合成作廢作業', task_id: taskId, status: null,
      current_status: null, amount: null, point_changes: [], transaction_id: null, basis_rev: null,
    }
    const reversal_amounts = [
      { student: { id: rewarded.studentId, seat: 1, name: '測試01' }, amount: -7 },
      { student: { id: penalized.studentId, seat: 2, name: '測試02' }, amount: 5 },
    ].sort((a, b) => a.student.id.localeCompare(b.student.id))
    const { rows: [firstReversal] } = await f.client.query(`
      SELECT t.transaction_id, t.amount::int AS amount
      FROM ppt.operations AS op
      JOIN ppt.transactions AS t ON t.class_id = op.class_id
        AND t.transaction_id = op.receipt->'result'->'transactions'->>0
      WHERE op.class_id = $1 AND op.op_id = $2
    `, [f.classId, voidOp.op_id])
    const [voided, restored] = await history(done.call_id)
    expect.soft(voided).toEqual({
      ...common, ...firstReversal, op_id: voidOp.op_id, type: 'task.void',
      changes: [{ field: 'voided', before: false, after: true }],
      reversal_amounts, cancelled_proposal_count: 1, unresolved_legacy_effect_count: 1,
    })
    expect(restored).toEqual({
      ...common, op_id: restoreOp.op_id, type: 'task.restore',
      changes: [{ field: 'voided', before: true, after: false }],
    })
  })

  test('老師摘要的訂正成員帶訂正 ID 與實際輪次，沿用原可撤銷資格', async () => {
    const f = await fixture()
    const history = await teacherHistory(f)
    const target = await assignTask(f.client, f, { title: '合成第二輪作業' })
    const first = await createRound(f.client, target)
    await commitOperation(f.client, changeRound(first, 'cancel', { rev: 1 }, { reverse_effects: false }))
    const op = requireRound(target)
    const done = await f.submit([op])
    expect(done.receipts).toMatchObject([{ code: 'OK' }])
    expect(await history(done.call_id)).toMatchObject([{
      op_id: op.op_id, type: 'correction.require', student: { id: f.studentId, seat: 1, name: '測試01' },
      task_id: target.taskId, correction_id: op.payload.correction_id, round: 2,
      result: 'committed', can_undo: true, current_status: 'required', basis_rev: 1, point_changes: [],
    }])
  })

  test('經本機 MCP HTTP 建作業與兩人訂正，整批撤銷後老師摘要仍可更正作業', async () => {
    const f = await fixture(2, true)
    const { client, classId, studentIds, pool, submit } = f
    const task = createTask(classId)
    const taskId = task.payload.task_id
    const corrections = studentIds.map(studentId => requireRound({ classId, taskId, studentId }))
    const batch = await submit([task, ...corrections])
    expect(batch.receipts).toMatchObject(Array(3).fill({ code: 'OK' }))
    const teacherApp = buildV2App({ pool })
    onTestFinished(() => teacherApp.close())
    const token = await createTestSession(client, teacher.id)
    const history = () => readJson({ app: teacherApp, token, target: f }, 'state')
    const members = state => state.agent_batches.find(row => row.batch_id === batch.call_id).members
    expect(members(await history())).toMatchObject([
      { op_id: task.op_id, result: 'correctable', can_undo: false },
      ...corrections.map(({ op_id }) => ({ op_id, result: 'committed', can_undo: true })),
    ])
    expect((await submit([batchUndo(classId, batch.call_id, 3)])).receipts).toMatchObject([{
      code: 'OK', result: { items: [
        ...corrections.toReversed().map(({ op_id }) => ({ target_op_id: op_id, code: 'OK' })),
        { target_op_id: task.op_id, code: 'NOT_UNDOABLE' },
      ] },
    }])
    expect(members(await history())).toMatchObject([
      { op_id: task.op_id, task_id: taskId, result: 'correctable', can_undo: false },
      ...corrections.map(({ op_id }) => ({ op_id, task_id: taskId, result: 'undone', can_undo: false })),
    ])
    const { rows } = await client.query('SELECT status FROM ppt.corrections WHERE class_id = $1 AND task_id = $2',
      [classId, taskId])
    expect(rows).toEqual([{ status: 'cancelled' }, { status: 'cancelled' }])
  })

  test('村莊歷史使用十種作業與訂正動作的白話名稱', () => {
    const labels = {
      'task.create': '新增作業', 'task.update': '改作業資料', 'task.void': '作廢作業', 'task.restore': '恢復作業',
      'correction.require': '要求訂正', 'correction.mark_returned': '標記已交回訂正',
      'correction.confirm': '確認訂正', 'correction.redo': '退回重訂', 'correction.cancel': '取消訂正',
      'correction.set_due': '改訂正期限',
    }
    for (const [type, label] of Object.entries(labels)) expect(actionLabel({ type })).toBe(label)
  })

  test.each(['submission.propose', 'confirmation.confirm', 'confirmation.reject'])(
    'MCP SQL 固定入口拒絕 %s，留下逐筆收據',
    async type => {
      const f = await fixture()
      const { client, classId, pool, token, call } = f
      const [target] = await addAgentTask(client, f)
      const proposal = propose(target, 'on_time')
      await commitOperation(client, proposal)
      const [{ confirmation_id }] = await confirmationsFor(client, classId)
      const op = type === proposal.type ? propose(target, 'on_time') : confirm(classId, confirmation_id, type)
      expect(await call('submit_operations', { call_id: randomUUID(), ops: [entry(op)] })).toMatchObject({ isError: true })
      const callId = randomUUID()
      const { rows: [{ receipt }] } = await pool.query(
        'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS receipt',
        [hashMcpToken(token), classId, callId, JSON.stringify([entry(op)])],
      )
      expect(receipt.receipts).toMatchObject([{ op_id: op.op_id, status: 'rejected', code: 'FORBIDDEN_ROLE' }])
      const saved = await client.query('SELECT receipt FROM ppt.operations WHERE op_id = $1 AND batch_id = $2',
        [op.op_id, callId])
      expect(saved.rows).toEqual([{ receipt: receipt.receipts[0] }])
      expect(await confirmationsFor(client, classId)).toMatchObject([{ status: 'pending' }])
    },
  )

  test('作業及訂正的公告提供日曆日期格式，所有新類型都拒絕未知欄位', async () => {
    const { classId, call, studentId } = await fixture()
    const { inputSchema } = createMcpTools().findTool('submit_operations')
    const variants = inputSchema.properties.ops.items.oneOf
    const fields = type => variants.find(variant => variant.properties.type.const === type).properties.payload.properties
    expect(fields('task.create').published_on).toMatchObject({ type: 'string', format: 'date' })
    expect(fields('task.update').due_on).toMatchObject({ type: 'string', format: 'date' })
    expect(fields('correction.require').due_on.oneOf).toMatchObject([{ type: 'string', format: 'date' }, { type: 'null' }])

    const task = createTask(classId)
    const taskId = task.payload.task_id
    const require = requireRound({ classId, taskId, studentId })
    const round = { classId, correctionId: require.payload.correction_id }
    const ops = [
      task, updateTask(classId, taskId, { title: '合成' }), voidTask(classId, taskId, false),
      restoreTask(classId, taskId), require,
      changeRound(round, 'mark_returned', { rev: 1 }), changeRound(round, 'confirm', { rev: 1 }),
      changeRound(round, 'redo', { rev: 1 }, { next_correction_id: randomUUID() }),
      changeRound(round, 'cancel', { rev: 1 }, { reverse_effects: false }),
      changeRound(round, 'set_due', { rev: 1 }, { due_on: null }),
    ].map(entry)
    for (const op of ops) {
      expect(await call('submit_operations', {
        call_id: randomUUID(), ops: [{ ...op, payload: { ...op.payload, unknown: true } }],
      })).toMatchObject({ isError: true })
    }
  })

  test('既有資料庫分段套用與完整安裝的入口、權限及登記一致', async () => {
    const { client } = database
    const signature = `
      SELECT n.nspname, p.proname, pg_get_functiondef(p.oid) AS definition, p.proacl
      FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('ppt', 'ppt_agent') AND p.proname IN (
        'mcp_operation_registry', 'execute_claimed_operation',
        'mcp_get_tasks_and_submissions', 'mcp_get_schoolwork', 'mcp_get_agent_batches',
        'mcp_submit_operations', 'mcp_task_void_result'
      )
      ORDER BY n.nspname, p.proname, p.pronargs
    `
    const installed = (await client.query(signature)).rows
    const guards = `
      SELECT to_regprocedure('ppt.check_mcp_schoolwork_branch(jsonb, jsonb)') AS guard,
        to_regprocedure('ppt.correction_has_undoable_basis(ppt.corrections)') AS basis
    `
    expect.soft((await client.query(guards)).rows).toEqual([{ guard: null, basis: null }])
    const scripts = [
      '091-operation-execution.sql', '349-mcp-schoolwork-guards.sql',
      '999-zb-mcp-submit.sql', '999-zc-mcp-agent-batches.sql', '999-zd-mcp-schoolwork-versions.sql',
    ]
    await client.query('BEGIN')
    try {
      await client.query(`
        SET LOCAL ROLE ppt_owner;
        CREATE OR REPLACE FUNCTION ppt.check_mcp_schoolwork_branch(p_op jsonb, p_actor jsonb)
          RETURNS void LANGUAGE sql AS 'SELECT NULL::void';
        CREATE OR REPLACE FUNCTION ppt.correction_has_undoable_basis(p_round ppt.corrections)
          RETURNS boolean LANGUAGE sql AS 'SELECT false';
        DROP FUNCTION ppt_agent.mcp_get_schoolwork(text, text, text, text, text, integer);
      `)
      for (const file of scripts) {
        await client.query(await readFile(new URL('../../db-v2/sql/' + file, import.meta.url), 'utf8'))
      }
      expect.soft((await client.query(guards)).rows).toEqual([{ guard: null, basis: null }])
      expect((await client.query(signature)).rows).toEqual(installed)
    } finally {
      await client.query('ROLLBACK')
    }
  })
})
