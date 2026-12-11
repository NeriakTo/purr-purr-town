import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { classroomChanges } from '../../../src/revamp/village-history/agent-history-classroom.js'
import { actionLabel, resultLabels, schoolworkChanges } from '../../../src/revamp/village-history/agent-history-model.js'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { addClass } from '../../db-v2/test-support/operations.js'
import { commitOperation, createTask, operation, updateTask } from '../../db-v2/test-support/schoolwork.js'
import { describeDatabase } from '../../db-v2/test-support/suite.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { queryAgentBatches } from '../read/agent-batches.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'
import { createMcpTools } from './tools.js'

const subject = '合成科目甲'
const keyword = '合成關鍵字'
const type = 'student.set_exempt_subjects'
const taskFields = { title: '合成課堂練習', due_on: '2026-11-22' }
const wire = ({ op_id, type, payload, expect }) => ({ op_id, type, payload, ...(expect && { expect }) })
const receipt = ({ op_id }, code, class_seq = null) => ({
  op_id, status: code === 'OK' ? 'committed' : 'rejected', code, class_seq, replayed: false,
})

describeDatabase('小野科目操作及讀取', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture(count = 1) {
    const { client } = database
    const target = await addAgentClass(client, count)
    const { classId, studentId } = target
    await client.query(`
      UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1
    `, [classId])
    await client.query('UPDATE ppt.students SET exempt_rules = $3 WHERE class_id = $1 AND student_id = $2',
      [classId, studentId, JSON.stringify([{ keyword, taskType: '作業' }])])
    const pool = database.createWebsitePool()
    let secret
    await runTokenCommand(pool, ['issue', '--label', '合成科目讀取', '--class', classId], value => { secret = value })
    const hash = hashMcpToken(secret)
    const tools = createMcpTools(pool)
    const call = (name, args = {}) => tools.call(tools.findTool(name), { hash, class_ids: [classId] },
      { class_id: classId, ...args }, 1)
    const write = (ops, call_id = randomUUID()) => call('submit_operations', { call_id, ops: ops.map(wire) })
    const setSubjects = (rev, subjects = [subject], student_id = studentId) =>
      operation(classId, type, { student_id, subjects }, { rev })
    return { ...target, client, pool, hash, call, write, setSubjects }
  }

  test('帶科目發布全班只讓不用交這科的學生免交，改作業仍拒收科目', async () => {
    const f = await fixture(5)
    const [first, second, third, home, fifth] = f.studentIds
    await f.client.query(
      "UPDATE ppt.students SET enrollment_status = 'home_study' WHERE class_id = $1 AND student_id = $2",
      [f.classId, home])
    for (const [studentId, subjects] of [[first, ['國語']], [second, ['國語', subject]], [third, ['數學']], [home, ['國語']]]) {
      await f.client.query('UPDATE ppt.students SET exempt_subjects = $3 WHERE class_id = $1 AND student_id = $2',
        [f.classId, studentId, JSON.stringify(subjects)])
    }
    const op = createTask(f.classId, { ...taskFields, subject: '國語' })
    const callId = randomUUID()
    expect((await f.write([op], callId)).structuredContent).toEqual({
      call_id: callId, receipts: [receipt(op, 'OK', 1)],
    })
    const { rows } = await f.client.query(`
      SELECT s.student_id, s.status FROM ppt.submissions s JOIN ppt.students st USING (class_id, student_id)
      WHERE s.class_id = $1 AND s.task_id = $2 ORDER BY st.seat_number
    `, [f.classId, op.payload.task_id])
    expect(rows).toEqual([first, second, third, fifth].map((student_id, index) => ({
      student_id, status: index < 2 ? 'exempt' : 'pending',
    })))
    for (const invalid of [
      updateTask(f.classId, op.payload.task_id, { subject }),
      createTask(f.classId, { ...taskFields, subject: '' }),
      createTask(f.classId, { ...taskFields, subject: '科'.repeat(51) }),
    ]) expect((await f.write([invalid])).isError).toBe(true)
  })

  test('名冊與作業逐頁保留原欄位，多回不用交的科目與作業科目', async () => {
    const f = await fixture(2)
    await commitOperation(f.client, f.setSubjects(1))
    const withSubject = createTask(f.classId, { ...taskFields, subject })
    const withoutSubject = createTask(f.classId, taskFields)
    await commitOperation(f.client, withSubject)
    await commitOperation(f.client, withoutSubject)
    const roster = (await f.pool.query('SELECT * FROM ppt_agent.mcp_get_roster($1, $2, NULL, NULL, 10)',
      [f.hash, f.classId])).rows
    const schoolwork = (await f.pool.query('SELECT * FROM ppt_agent.mcp_get_schoolwork($1, $2, NULL, NULL, NULL, 10)',
      [f.hash, f.classId])).rows
    for (const [name, key, rows] of [
      ['get_students', 'students', roster.map((row, index) => ({ ...row, exempt_subjects: index ? [] : [subject] }))],
      ['get_tasks_and_submissions', 'tasks_and_submissions', schoolwork.map(row => ({
        ...row, subject: row.task_id === withSubject.payload.task_id ? subject : null,
      }))],
    ]) {
      let cursor
      for (const [index, row] of rows.entries()) {
        const page = (await f.call(name, { limit: 1, ...(cursor && { cursor }) })).structuredContent
        expect(page).toEqual({ [key]: [row], next_cursor: index < rows.length - 1 ? expect.any(String) : null })
        cursor = page.next_cursor
      }
    }
  })

  test('兩支新讀取函式拒絕無效、過期、撤銷與單側班級授權', async () => {
    const f = await fixture()
    const classOnly = (await addAgentClass(f.client, 0)).classId
    const tokenOnly = (await addClass(f.client, { students: [] })).classId
    const hashes = {}
    for (const state of ['valid', 'expired', 'revoked']) {
      const hash = hashMcpToken(randomUUID())
      await f.client.query(`
        INSERT INTO ppt_web_state.mcp_tokens (token_id, token_hash, label, class_ids, expires_at, revoked_at)
        VALUES ($1, $2, '合成授權', $3, CASE WHEN $4 = 'expired' THEN now() END,
          CASE WHEN $4 = 'revoked' THEN now() END)
      `, [randomUUID(), hash, [f.classId, tokenOnly], state])
      hashes[state] = hash
    }
    for (const signature of [
      'mcp_get_roster_with_subjects($1, $2, NULL, NULL, 1)',
      'mcp_get_schoolwork_with_subject($1, $2, NULL, NULL, NULL, 1)',
    ]) {
      const read = (hash, classId) => f.pool.query('SELECT * FROM ppt_agent.' + signature, [hash, classId])
      await expect(read(hashes.valid, f.classId)).resolves.toHaveProperty('rows')
      for (const [hash, classId] of [
        ['0'.repeat(64), f.classId], [hashes.expired, f.classId], [hashes.revoked, f.classId],
        [hashes.valid, classOnly], [hashes.valid, tokenOnly],
      ]) await expect(read(hash, classId)).rejects.toHaveProperty('code', '42501')
    }
  })

  test('小野儲存與讀取科目清單，回覆省略內部上限', async () => {
    const f = await fixture()
    await f.client.query(`
      INSERT INTO ppt.settings_entries (class_id, key, value) VALUES ($1, 'agentLimits', '{}'::jsonb)
    `, [f.classId])
    const op = operation(f.classId, 'setting.set', { key: 'subjects', value: ['國語', subject] }, { rev: 0 })
    const callId = randomUUID()
    expect((await f.write([op], callId)).structuredContent).toEqual({
      call_id: callId, receipts: [receipt(op, 'OK', 1)],
    })
    expect((await f.call('get_settings')).structuredContent).toEqual({
      settings: [{ ...op.payload, rev: 1, last_op_id: op.op_id }], next_cursor: null,
    })
  })

  test('小野送出與批次讀取不洩漏科目資料，老師摘要保留前後值與科目', async () => {
    const f = await fixture()
    const op = f.setSubjects(1, [subject, '國語'])
    const stale = f.setSubjects(1)
    const foreign = f.setSubjects(1, [subject], randomUUID())
    const duplicate = f.setSubjects(2, [subject, subject])
    const task = createTask(f.classId, { ...taskFields, subject })
    const callId = randomUUID()
    const response = await f.write([op, stale, foreign, task], callId)
    expect(response.structuredContent).toEqual({
      call_id: callId, receipts: [
        receipt(op, 'OK', 1),
        { ...receipt(stale, 'STALE_STATE'), current: {
          student_id: f.studentId, rev: 2, last_op_id: op.op_id,
          value: { seat_number: 1, enrollment_status: 'enrolled', group_key: null },
        } },
        receipt(foreign, 'NOT_FOUND'), receipt(task, 'OK', 2),
      ],
    })
    const malformed = await f.write([duplicate])
    expect(malformed.isError).toBe(true)
    const mcpBatches = await f.call('get_agent_batches')
    expect(mcpBatches.isError).toBeUndefined()
    for (const item of [response, malformed, mcpBatches]) {
      for (const marker of [subject, keyword, '測試01']) expect(JSON.stringify(item)).not.toContain(marker)
    }
    const [batch] = await queryAgentBatches(f.client, f.classId, new Date())
    const member = batch.members.find(item => item.op_id === op.op_id)
    expect({ seats: batch.seats, can_undo: member.can_undo, result: resultLabels[member.result], changes: member.changes })
      .toEqual({ seats: [1], can_undo: false, result: '可更正',
        changes: [{ field: 'exempt_subjects', before: [], after: [subject, '國語'] }] })
    expect(actionLabel(member)).toBe('改不用交的科目')
    expect(classroomChanges(member, [])).toEqual([{
      field: 'exempt_subjects', label: '不用交的科目', before: '尚未設定', after: subject + '、國語',
    }])
    const created = batch.members.find(item => item.op_id === task.op_id)
    expect(created.changes).toEqual([
      { field: 'title', after: taskFields.title }, { field: 'task_type', after: '作業' },
      { field: 'subject', after: subject }, { field: 'page_text', after: null },
      { field: 'due_on', after: taskFields.due_on }, { field: 'published_on', after: '2026-11-21' },
      { field: 'assignee_ids', after: null },
    ])
    expect(schoolworkChanges(created)).toEqual([
      { label: '作業', before: '尚未建立', after: taskFields.title + ' · 截止 11/22' },
      { label: '科目', before: '尚未建立', after: subject },
    ])
    expect(actionLabel({ type: 'setting.set', setting: { key: 'subjects' } })).toBe('改科目')
  })
})
