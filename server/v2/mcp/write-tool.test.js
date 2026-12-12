import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from 'vitest'
import { addAgentClass, addAgentTask, addManualRule } from '../../db-v2/test-support/agent-fixtures.js'
import { propose } from '../../db-v2/test-support/confirmations.js'
import { teacher as classOwner } from '../../db-v2/test-support/operations.js'
import { commitOperation, createTask } from '../../db-v2/test-support/schoolwork.js'
import { buildV2App } from '../app.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { createTestSession } from '../test-support/fixtures.js'
import { readJson } from '../test-support/read-json.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'

const bearer = 'f'.repeat(64)
const call = (app, name, args, token = bearer) => app.inject({
  method: 'POST',
  url: '/mcp',
  headers: { authorization: 'Bearer ' + token },
  payload: {
    jsonrpc: '2.0', id: 1,
    method: name ? 'tools/call' : 'tools/list',
    ...(name && { params: { name, arguments: args } }),
  },
})
const adjust = (student_id = '合成學生') => ({
  op_id: randomUUID(), type: 'points.adjust', payload: { student_id, amount: 12 },
})
const checkIn = (student_id, task_id, status, expectVersion) => ({
  op_id: randomUUID(), type: 'submission.set_status', payload: { student_id, task_id, status }, expect: expectVersion,
})
const batch = (ops = [adjust()], class_id = '合成班') => ({ call_id: randomUUID(), class_id, ops })

function result(response) {
  expect(response.statusCode).toBe(200)
  const body = response.json()
  expect(body.error).toBeUndefined()
  expect(body.result.isError).toBeUndefined()
  return body.result.structuredContent
}

function mockApp(receipts) {
  const queries = []
  const phases = []
  const logger = { info: vi.fn() }
  const pool = {
    connect: async () => ({
      on() {}, off() {}, release() {},
      async query(sql, values) {
        queries.push({ sql, values })
        if (sql.includes('ppt_web_state.mcp_tokens')) {
          expect(values).toEqual([hashMcpToken(bearer)])
          if (sql.includes('UPDATE')) {
            phases.push('touch')
            return { rows: [{ token_id: '合成權杖編號', class_ids: ['合成班'] }] }
          }
          return { rows: [{ token_id: '合成權杖編號', class_ids: ['合成班'], needs_touch: true }] }
        }
        if (sql === 'COMMIT') {
          phases.push('commit')
          return { command: 'COMMIT' }
        }
        if (/^(BEGIN|SET LOCAL|ROLLBACK)\b/.test(sql)) return {}
        if (sql.includes('ppt_agent.mcp_submit_operations')) {
          phases.push('write')
          return { rows: [{ receipt: { call_id: values[2], receipts } }] }
        }
        throw new Error('未預期查詢')
      },
    }),
  }
  const app = buildMcpApp({ pool, logger })
  onTestFinished(() => app.close())
  return { app, queries, phases, logger }
}

test('公告嚴格分流的四十四種 payload，也拒絕未知欄位、非第四版編號及超過 50 筆', async () => {
  const { app, queries } = mockApp([])
  const list = (await call(app)).json().result.tools
  const write = list.find(tool => tool.name === 'submit_operations')
  expect(write?.inputSchema.properties.ops).toMatchObject({ minItems: 1, maxItems: 50, items: {
    oneOf: expect.any(Array),
  } })
  expect(write.description).toBe('有序提交點收、加扣分、規則、作業、訂正、點數更正、購買商品、使用道具、商品設定、村莊資料與封存、村民名冊、不用交的科目、小隊、公告與座位表、規則與職務設定、值日生、發放薪資、村莊設定、評語與評量。改鎖定的欄位要先解鎖。座位表同一格不能同時放學生和物件。在家自學的學生不能記訂正。可撤銷本班的單筆操作或小野的整批，回傳逐筆收據。')
  const variants = write.inputSchema.properties.ops.items.oneOf
  expect(variants.map(variant => variant.properties.type.const)).toEqual([
    'submission.set_status', 'points.adjust', 'points.apply_rule', 'op.undo', 'batch.undo',
    'task.create', 'task.update', 'task.void', 'task.restore', 'correction.require', 'correction.mark_returned',
    'correction.confirm', 'correction.redo', 'correction.cancel', 'correction.set_due',
    'tx.correct', 'shop.purchase', 'inventory.use', 'product.save', 'product.retire',
    'class.update_info', 'class.set_status', 'student.add', 'student.update_profile', 'student.set_enrollment',
    'student.set_exempt_rules', 'student.set_exempt_subjects', 'group.assign_students', 'group.save', 'announcement.save',
    'announcement.remove', 'seating.save',
    'payroll.run', 'duty.set', 'duty.pay', 'job.save', 'job.retire', 'job.set_assignees',
    'rule.save', 'rule.retire', 'setting.set',
    'comment.save', 'comment.set_lock', 'comment_assessment.save',
  ])
  for (const variant of variants) {
    expect(variant.additionalProperties).toBe(false)
    expect(variant.properties.payload.additionalProperties).toBe(false)
  }

  const valid = batch()
  const [op] = valid.ops
  const patch = fields => ({ ...valid, ops: [{ ...op, ...fields }] })
  for (const invalid of [
    { ...valid, actor: 'agent' }, { ...valid, role: 'teacher' }, { ...valid, token_id: '合成編號' },
    { ...valid, class_ids: ['外班'] }, { ...valid, note: '過'.repeat(1001) },
    { ...valid, call_id: '12345678-abcd-5abc-8abc-0123456789ab' },
    { ...valid, ops: [] }, { ...valid, ops: Array.from({ length: 51 }, () => adjust()) },
    { ...valid, ops: [op, op] }, patch({ op_id: op.op_id + '\n' }), patch({ type: 'tx.reverse' }),
    patch({ op_id: '12345678-abcd-5abc-8abc-0123456789ab' }),
    patch({ actor: 'teacher' }), patch({ expect: { rev: 1 } }),
    patch({ payload: { ...op.payload, unknown: true } }), patch({ payload: { ...op.payload, amount: '12' } }),
    patch({ payload: { ...op.payload, amount: 0 } }),
    batch([checkIn('生', '作業', 'on_time', { rev: 1, after_op: op.op_id })]),
    batch([checkIn('生', '作業', 'on_time', { rev: -1 })]),
    batch([checkIn('生', '作業', 'on_time', undefined)]),
    patch({ type: 'points.apply_rule', payload: { student_id: '生', rule_id: '規則', rule_version: 0 } }),
  ]) {
    const response = await call(app, 'submit_operations', invalid)
    expect(response.json().result).toMatchObject({
      isError: true, content: [{ type: 'text', text: '工具參數不合法' }],
    })
  }
  expect(queries.some(({ sql }) => sql.includes('mcp_submit_operations'))).toBe(false)
})

test('獨立更新使用時間後才繫結雜湊寫入，僅回傳允許的收據欄位且日誌不含本文', async () => {
  const args = { ...batch(), note: '合成本文記號' }
  const [op] = args.ops
  const { app, queries, phases, logger } = mockApp([{
    op_id: op.op_id, status: 'rejected', code: 'STALE_STATE', class_seq: null, replayed: false,
    result: { secret: '敏感記號' },
    current: {
      rev: 2, last_op_id: '已成立編號', actor: { id: '敏感記號' }, committed_at: '不公開時間',
      value: { status: 'on_time', assignment_active: true, note: '敏感記號' },
      proposal: { confirmation_id: '敏感記號' },
    },
  }])
  expect(result(await call(app, 'submit_operations', args))).toEqual({
    call_id: args.call_id,
    receipts: [{
      op_id: op.op_id, status: 'rejected', code: 'STALE_STATE', class_seq: null, replayed: false,
      current: { rev: 2, last_op_id: '已成立編號', value: { status: 'on_time', assignment_active: true }, has_pending_proposal: true },
    }],
  })
  expect(phases).toEqual(['touch', 'commit', 'write', 'commit'])
  expect(queries.find(({ sql }) => sql.includes('mcp_submit_operations')).values)
    .toEqual([hashMcpToken(bearer), args.class_id, args.call_id, args.note, JSON.stringify(args.ops)])
  expect(logger.info.mock.calls).toEqual([
    [{ token_id: '合成權杖編號', method: 'submit_operations', code: 200, elapsed_ms: expect.any(Number) }],
  ])
})

const undoOp = (target_op_id = randomUUID()) => ({ op_id: randomUUID(), type: 'op.undo', payload: { target_op_id } })
const undoBatch = (batch_id = randomUUID(), expect_op_count = 1) => ({
  op_id: randomUUID(), type: 'batch.undo', payload: { batch_id, expect_op_count },
})

test('撤銷工具拒絕版本、未知欄位及非法整批成立數', async () => {
  const { app, queries } = mockApp([])
  const single = undoOp()
  const whole = undoBatch()
  for (const op of [
    { ...single, expect: { rev: 1 } },
    { ...whole, expect: { rev: 1 } },
    { ...single, payload: { ...single.payload, secret: true } },
    { ...whole, payload: { ...whole.payload, secret: true } },
    undoBatch(whole.payload.batch_id, 0), undoBatch(whole.payload.batch_id, 1.5),
  ]) {
    const response = await call(app, 'submit_operations', batch([op]))
    expect(response.json().result).toMatchObject({ isError: true, content: [{ type: 'text', text: '工具參數不合法' }] })
  }
  expect(queries.some(({ sql }) => sql.includes('mcp_submit_operations'))).toBe(false)
  result(await call(app, 'submit_operations', batch([single, whole])))
})

test('撤銷收據只給新成立數、衝突原因與逐筆結果必要欄位', async () => {
  const [stale, conflict, whole, other] = [undoBatch(), undoOp(), undoBatch(), undoOp()]
  const secret = '編號以外不應回傳的合成記號'
  const targetId = randomUUID()
  const raw = (op, code, extra) => ({
    op_id: op.op_id, status: code === 'OK' ? 'committed' : 'rejected', code,
    class_seq: code === 'OK' ? 1 : null, replayed: false, changes: [{ secret }], ...extra,
  })
  const { app } = mockApp([
    raw(stale, 'STALE_STATE', { current: { op_count: 2, secret } }),
    raw(conflict, 'UNDO_CONFLICT', { current: { reason: 'proposal_pending', secret } }),
    raw(whole, 'OK', { result: { items: [
      { target_op_id: targetId, outcome: 'undone', undo_op_id: secret },
      { target_op_id: '合成衝突目標', outcome: 'skipped', code: 'UNDO_CONFLICT', current: { reason: 'proposal_pending', secret } },
      { target_op_id: '合成其他目標', outcome: 'skipped', code: 'NOT_UNDOABLE', current: { reason: secret } },
    ] }, warnings: [{ code: 'UNDO_EFFECT_MANUALLY_CHANGED', target_op_id: targetId, secret }] }),
    raw(other, 'SCOPE_FORBIDDEN', { current: { secret } }),
  ])
  const response = await call(app, 'submit_operations', batch([stale, conflict, whole, other]))
  const { receipts } = result(response)
  expect(receipts[0].current).toEqual({ op_count: 2 })
  expect(receipts[1].current).toEqual({ reason: 'proposal_pending' })
  expect(receipts[2]).toMatchObject({
    result: { items: [
      { target_op_id: targetId, code: 'OK' },
      { target_op_id: '合成衝突目標', code: 'UNDO_CONFLICT', reason: 'proposal_pending' },
      { target_op_id: '合成其他目標', code: 'NOT_UNDOABLE' },
    ] },
    warnings: [{ code: 'UNDO_EFFECT_MANUALLY_CHANGED', target_op_id: targetId }],
  })
  expect(receipts[3]).not.toHaveProperty('current')
  expect(response.body).not.toContain(secret)
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野 MCP 讀寫串接', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  test('用同一網站角色分頁讀取後點收加分，支援空列與 after_op，重送取回收據', async () => {
    const { client } = database
    const fixture = await addAgentClass(client, 2)
    const { classId, studentIds: [studentId, secondStudent] } = fixture
    const [target] = await addAgentTask(client, fixture)
    const { taskId } = target
    const ruleId = await addManualRule(client, classId, 17)
    await client.query('DELETE FROM ppt.submissions WHERE class_id = $1 AND task_id = $2 AND student_id = $3',
      [classId, taskId, secondStudent])
    await commitOperation(client, propose(target, 'on_time'))
    const pool = database.createWebsitePool()
    const print = vi.fn()
    await runTokenCommand(pool, ['issue', '--label', '合成驗收', '--class', classId], print)
    const token = print.mock.calls[0][0]
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())
    const read = (name, extra) => call(app, name, { class_id: classId, ...extra }, token)
    const first = result(await read('get_students', { limit: 1 }))
    expect(first.students).toEqual([expect.objectContaining({ student_id: studentId })])
    expect(result(await read('get_students', { cursor: first.next_cursor })).students)
      .toEqual([expect.objectContaining({ student_id: secondStudent })])
    expect((await read('get_rules', { cursor: first.next_cursor })).json().result.isError).toBe(true)
    expect(result(await read('get_tasks_and_submissions')).tasks_and_submissions)
      .toEqual([expect.objectContaining({ task_id: taskId, student_id: studentId, has_pending_proposal: true })])
    const { rules: [rule] } = result(await read('get_rules'))
    expect(rule).toMatchObject({ rule_id: ruleId, rev: 1, enabled: true })

    const firstCheckIn = checkIn(secondStudent, taskId, 'on_time', { rev: 0 })
    const args = batch([
      checkIn(studentId, taskId, 'on_time', { rev: 1 }),
      firstCheckIn, checkIn(secondStudent, taskId, 'late', { after_op: firstCheckIn.op_id }),
      adjust(secondStudent),
      { op_id: randomUUID(), type: 'points.apply_rule', payload: { student_id: secondStudent, rule_id: ruleId, rule_version: rule.rev } },
    ], classId)
    const submitted = result(await call(app, 'submit_operations', args, token))
    expect(submitted.receipts[0]).toEqual({
      op_id: args.ops[0].op_id, status: 'committed', code: 'OK', class_seq: expect.any(Number), replayed: false,
      result: { cancelled_proposal_count: 1 },
    })
    expect(result(await read('get_tasks_and_submissions')).tasks_and_submissions).toContainEqual(
      expect.objectContaining({ task_id: taskId, student_id: studentId, has_pending_proposal: false }),
    )
    expect(submitted.receipts.slice(1)).toMatchObject(Array(4).fill({
      status: 'committed', code: 'OK', class_seq: expect.any(Number), replayed: false,
    }))
    expect(result(await call(app, 'submit_operations', args, token))).toEqual({
      ...submitted, receipts: submitted.receipts.map(receipt => ({ ...receipt, replayed: true })),
    })
  })

  test('分頁找回假班批次並撤銷，讀寫回覆不含六種原始資料記號', async () => {
    const { client } = database
    const [name, alias, teacher, reason, note, comment] = [
      '合成學生姓名記號', '合成別名記號', '合成教師記號', '合成加分原因記號', '合成批次備註記號', '合成評語正文記號',
    ]
    const fixture = await addAgentClass(client, 2)
    const { classId, studentIds: [firstId, secondId] } = fixture
    const [target] = await addAgentTask(client, fixture)
    await client.query('UPDATE ppt.students SET name = $1 WHERE class_id = $2 AND student_id = $3', [name, classId, firstId])
    await client.query('UPDATE ppt.classes SET alias = $1, teacher = $2 WHERE class_id = $3', [alias, teacher, classId])
    await client.query(`INSERT INTO ppt.comments(class_id, student_id, semester, comment)
      VALUES ($1, $2, '115-1', $3)`, [classId, firstId, comment])
    await client.query('DELETE FROM ppt.submissions WHERE class_id = $1 AND task_id = $2 AND student_id = $3',
      [classId, target.taskId, firstId])
    const pool = database.createWebsitePool()
    const print = vi.fn()
    await runTokenCommand(pool, ['issue', '--label', '合成自撤驗收', '--class', classId], print)
    const token = print.mock.calls[0][0]
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())
    async function checked(tool, args) {
      const response = await call(app, tool, args, token)
      for (const marker of [name, alias, teacher, reason, note, comment]) expect(response.body).not.toContain(marker)
      return result(response)
    }
    const submit = args => checked('submit_operations', args)
    const read = extra => checked('get_agent_batches', { class_id: classId, ...extra })
    const mark = checkIn(firstId, target.taskId, 'pending', { rev: 0 })
    const markCall = batch([mark], classId)
    expect((await submit(markCall)).receipts).toMatchObject([{ code: 'OK' }])
    await commitOperation(client, propose(target, 'on_time'))
    expect((await read()).batches[0].members).toMatchObject([{ op_id: mark.op_id, can_undo: true }])
    expect((await submit(batch([undoOp(mark.op_id)], classId))).receipts).toMatchObject([
      { status: 'committed', code: 'OK', result: { cancelled_proposal_count: 1 } },
    ])
    const additions = [firstId, secondId].map(studentId => {
      const op = adjust(studentId)
      return { ...op, payload: { ...op.payload, reason } }
    })
    const args = { ...batch(additions, classId), note }
    expect((await submit(args)).receipts).toMatchObject([{ code: 'OK' }, { code: 'OK' }])

    const first = await read({ limit: 1 })
    expect(first.next_cursor).toEqual(expect.any(String))
    const [saved] = first.batches
    expect(saved).toEqual({
      batch_id: args.call_id, effective_at: expect.any(String), op_count: 2, undone: false, pending_held: false,
      members: additions.map(({ op_id, type, payload }) => ({
        op_id, type, status: 'committed', code: 'OK', can_undo: true, student_id: payload.student_id, amount: 12,
      })),
    })
    const second = await read({ limit: 1, cursor: first.next_cursor })
    expect(second.batches[0].members).toMatchObject([{ type: 'op.undo', target_op_id: mark.op_id, can_undo: false }])
    const third = await read({ limit: 1, cursor: second.next_cursor })
    expect(third.batches[0].members).toMatchObject([{ type: 'submission.set_status', task_id: target.taskId,
      student_id: firstId, status_value: 'pending', can_undo: false }])
    expect(third.next_cursor).toBeNull()
    expect((await submit(batch([undoBatch(saved.batch_id, 1)], classId))).receipts)
      .toMatchObject([{ code: 'STALE_STATE', current: { op_count: 2 } }])
    const undone = await submit(batch([undoBatch(saved.batch_id, saved.op_count)], classId))
    expect(undone.receipts).toMatchObject([{ code: 'OK', result: { items: additions.toReversed().map(({ op_id }) => ({
      code: 'OK', target_op_id: op_id,
    })) }, warnings: [] }])
    const after = await read({})
    expect(after.batches.find(row => row.batch_id === args.call_id)).toMatchObject({
      undone: true, members: [{ can_undo: false }, { can_undo: false }],
    })
    expect(after.batches[0].members).toMatchObject([{ type: 'batch.undo', target_batch_id: args.call_id, can_undo: false }])

    // 模擬小野今天撤昨天的批次，從村莊歷史實際使用的讀取入口核對投影。
    await client.query("UPDATE ppt.operations SET committed_at = now() - interval '1 day' WHERE batch_id = $1",
      [args.call_id])
    const teacherApp = buildV2App({ pool })
    onTestFinished(() => teacherApp.close())
    const session = await createTestSession(client, classOwner.id)
    const { agent_batches: history } = await readJson({ app: teacherApp, token: session, target: fixture }, 'state')
    expect(history.find(row => row.batch_id === args.call_id).members).toMatchObject([
      { result: 'undone', can_undo: false }, { result: 'undone', can_undo: false },
    ])
    expect(history.find(row => row.batch_id === undone.call_id).members).toMatchObject([{
      type: 'batch.undo', can_undo: false, undo_targets: [
        { op_id: additions[1].op_id, type: 'points.adjust', amount: 12, student: { id: secondId, seat: 2 } },
        { op_id: additions[0].op_id, type: 'points.adjust', amount: 12, student: { id: firstId, seat: 1, name } },
      ],
    }])
  })

  test('回覆及老師摘要保留點收、單筆撤銷與整批撤銷的提議取消數', async () => {
    const { client } = database
    const fixture = await addAgentClass(client, 4)
    const { classId, studentIds } = fixture
    for (const [index, studentId] of studentIds.entries()) {
      await client.query('UPDATE ppt.students SET name = $1 WHERE class_id = $2 AND student_id = $3',
        ['測試0' + (index + 1), classId, studentId])
    }
    const task = createTask(classId, { title: '合成提議取消驗收' })
    await commitOperation(client, task)
    const taskId = task.payload.task_id
    await client.query('DELETE FROM ppt.submissions WHERE class_id = $1 AND task_id = $2 AND student_id <> $3',
      [classId, taskId, studentIds[0]])
    const pool = database.createWebsitePool()
    const print = vi.fn()
    await runTokenCommand(pool, ['issue', '--label', '合成提議取消驗收', '--class', classId], print)
    const mcp = buildMcpApp({ pool })
    const teacherApp = buildV2App({ pool })
    onTestFinished(async () => {
      await mcp.close()
      await teacherApp.close()
    })
    const submit = async args => result(await call(mcp, 'submit_operations', args, print.mock.calls[0][0]))
    const proposeFor = studentId => commitOperation(client, propose({ classId, taskId, studentId }, 'on_time'))

    await proposeFor(studentIds[0])
    const noop = await submit(batch([checkIn(studentIds[0], taskId, 'pending', { rev: 1 })], classId))
    const checked = await submit(batch([checkIn(studentIds[0], taskId, 'on_time', { rev: 1 })], classId))
    const assigned = studentIds.slice(1).map(id => checkIn(id, taskId, 'pending', { rev: 0 }))
    expect((await submit(batch([assigned[0]], classId))).receipts).toMatchObject([{ code: 'OK' }])
    const original = batch([...assigned.slice(1), adjust(studentIds[0])], classId)
    expect((await submit(original)).receipts).toMatchObject(Array(3).fill({ code: 'OK' }))
    for (const studentId of studentIds.slice(1)) await proposeFor(studentId)

    const single = await submit(batch([undoOp(assigned[0].op_id)], classId))
    const reverseAll = batch([undoBatch(original.call_id, 3)], classId)
    const whole = await submit(reverseAll)
    expect(whole.receipts[0].result.items).toEqual(original.ops.toReversed().map(op => ({
      target_op_id: op.op_id, code: 'OK',
    })))
    const token = await createTestSession(client, classOwner.id)
    const { agent_batches: history } = await readJson({ app: teacherApp, token, target: fixture }, 'state')
    for (const [saved, count] of [[noop, 0], [checked, 1], [single, 1], [whole, 2]]) {
      expect(saved.receipts).toMatchObject([{ code: 'OK', result: { cancelled_proposal_count: count } }])
      expect(history.find(row => row.batch_id === saved.call_id)?.members)
        .toMatchObject([{ cancelled_proposal_count: count }])
    }
    expect((await submit(reverseAll)).receipts).toEqual([{ ...whole.receipts[0], replayed: true }])
  })
})
