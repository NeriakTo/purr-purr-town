import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { authorizeAgent } from './test-support/agent.js'
import { uuidV5 } from './test-support/batch-uuid.js'
import { openTestDatabase } from './test-support/database.js'
import { addClass, adjustment, cancel, classSequence, submit, teacher } from './test-support/operations.js'
import { saveComment, system } from './test-support/comments.js'
import { agentSubmitAs, connectAsRole } from './test-support/roles.js'
import { setSetting } from './test-support/settings.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const migration = '999-teacher-comment-tags.sql'
const sql = new URL('./sql/', import.meta.url)
const entity = 'comment_quick_tags'
const subject = '綜合活動'
const otherTeacher = () => ({ kind: 'teacher', id: '測試老師-' + randomUUID() })
const save = (target, tags, expect = { rev: 0 }, field = subject) => ({
  op_id: randomUUID(), class_id: target.classId, type: entity + '.save', payload: { subject: field, tags }, expect,
})
const tagsOf = async (client, actor = teacher) => (await client.query(
  'SELECT subject, tags, rev, last_op_id FROM ppt.teacher_comment_tags WHERE teacher_id = $1 ORDER BY subject',
  [actor.id],
)).rows

describeDatabase('共用快速標籤 SQL', () => {
  const database = useTestDatabase()

  test('跨班版本、同班前置、刪空、還原、等值與重播', async () => {
    const { client } = database()
    const owner = otherTeacher()
    const first = await addClass(client, { owner })
    const second = await addClass(client, { owner })
    const send = operation => submit(client, operation, owner)
    const initial = save(first, ['測試標籤'])
    const receipt = await send(initial)
    expect(receipt).toMatchObject({ status: 'committed', changes: [{
      entity, key: subject, prev_rev: 0, rev: 1, last_op_id: initial.op_id,
      prev_value: null, value: ['測試標籤'],
    }] })
    expect(await send(initial)).toEqual({ ...receipt, replayed: true })
    expect(await send(save(second, [], { after_op: initial.op_id }))).toMatchObject({ code: 'STALE_STATE', current: { rev: 1 } })
    const empty = save(first, [], { after_op: initial.op_id })
    expect(await send(empty)).toMatchObject({ changes: [{ prev_rev: 1, rev: 2, value: [] }] })
    expect(await send(save(second, [], { rev: 2 }))).toMatchObject({
      result: { noop: true }, changes: [{ rev: 2, last_op_id: empty.op_id }],
    })
    const restore = save(second, null, { rev: 2 })
    expect(await send(restore)).toMatchObject({ changes: [{ prev_value: [], value: null, rev: 3 }] })
    expect(await tagsOf(client, owner)).toEqual([{ subject, tags: null, rev: 3, last_op_id: restore.op_id }])
  })

  test('雙連線跨班同科首列與既有列每版只成立一次，其他科與教師獨立', async () => {
    const { client, connect } = database()
    const other = await connect()
    const owner = otherTeacher()
    const first = await addClass(client, { owner })
    const second = await addClass(client, { owner })
    for (const rev of [0, 1]) {
      const results = await Promise.all([
        submit(client, save(first, ['測試甲' + rev], { rev }), owner),
        submit(other, save(second, ['測試乙' + rev], { rev }), owner),
      ])
      expect(results.map(r => r.code).sort()).toEqual(['OK', 'STALE_STATE'])
      expect((await tagsOf(client, owner))[0].rev).toBe(rev + 1)
    }
    const actor = otherTeacher()
    const third = await addClass(client, { owner: actor })
    expect(await submit(other, save(third, ['測試教師乙']), actor)).toMatchObject({ code: 'OK' })
    expect(await submit(client, save(first, ['測試其他科'], { rev: 0 }, '數學'), owner)).toMatchObject({ code: 'OK' })
    expect((await tagsOf(client, actor))[0].rev).toBe(1)
  })

  test('取消、拒收、跨科與換手不能借版，他班與封存拒收', async () => {
    const { client } = database()
    const first = await addClass(client)
    const actor = otherTeacher()
    const second = await addClass(client, { owner: actor })
    const prior = save(first, ['測試先前'])
    await submit(client, prior)
    expect(await submit(client, save(first, [], { after_op: prior.op_id }, '數學'))).toMatchObject({ code: 'STALE_STATE' })
    await client.query('UPDATE ppt.class_ownership SET teacher_id = $2 WHERE class_id = $1', [first.classId, actor.id])
    expect(await submit(client, prior, actor)).not.toHaveProperty('changes.0')
    expect(await cancel(client, first.classId, prior.op_id, actor)).not.toHaveProperty('changes.0')
    expect(await submit(client, save(first, [], { after_op: prior.op_id }), actor)).toMatchObject({ code: 'STALE_STATE' })
    const cancelled = save(second, [])
    await cancel(client, second.classId, cancelled.op_id, actor)
    const rejected = save(second, [5])
    await submit(client, rejected, actor)
    for (const item of [cancelled, rejected]) {
      expect(await submit(client, save(second, [], { after_op: item.op_id }), actor)).toMatchObject({ code: 'STALE_STATE' })
    }
    expect(await submit(client, save(second, []))).toMatchObject({ code: 'CLASS_FORBIDDEN' })
    await client.query("UPDATE ppt.classes SET status = 'archived' WHERE class_id = $1", [second.classId])
    expect(await submit(client, save(second, []), actor)).toMatchObject({ code: 'CLASS_ARCHIVED' })
    expect(await tagsOf(client, actor)).toEqual([])
  })

  test.each([
    { subject: '測試非法科目' }, { tags: {} }, { tags: [3] }, { tags: [''] }, { tags: ['  '] },
    { tags: [' 測試'] }, { tags: ['測試', '測試'] }, { teacher_id: '測試冒帶' },
  ])('拒絕無效標籤 payload %j', async patch => {
    const { client } = database()
    const owner = otherTeacher()
    const target = await addClass(client, { owner })
    const operation = save(target, ['測試'])
    Object.assign(operation.payload, patch)
    expect(await submit(client, operation, owner)).toMatchObject({ code: 'INVALID_PAYLOAD' })
    expect(await tagsOf(client, owner)).toEqual([])
  })

  test('小野與系統不能寫教師標籤，小野檢視保留已成立操作序號而無教師內容', async () => {
    const instance = database()
    const { client } = instance
    const owner = otherTeacher()
    const target = await addClass(client, { owner })
    await authorizeAgent(client, target.classId)
    const committed = save(target, ['測試教師私有文字'])
    const teacherReceipt = await submit(client, committed, owner)
    expect(teacherReceipt).toMatchObject({ code: 'OK' })
    const agent = await connectAsRole(instance, 'ppt_agent')
    try {
      const proposed = save(target, ['測試小野寫入'], { rev: 1 })
      const result = await agentSubmitAs(agent, target.classId, [proposed])
      expect(JSON.stringify(result)).toContain('FORBIDDEN_ROLE')
      const { rows } = await agent.query(
        'SELECT class_seq::int, payload, receipt FROM ppt_agent.operations WHERE op_id = $1', [committed.op_id])
      expect(rows).toEqual([{ class_seq: teacherReceipt.class_seq, payload: null, receipt: null }])
      await expect(agent.query('SELECT * FROM ppt.teacher_comment_tags')).rejects.toMatchObject({ code: '42501' })
    } finally { await agent.end() }
    const denied = save(target, ['測試系統寫入'], { rev: 1 })
    denied.op_id = uuidV5(target.classId, 'comment-quick-tags-system-fixture')
    expect((await submit(client, denied, system)).code).toBe('FORBIDDEN_ROLE')
    expect(await tagsOf(client, owner)).toEqual([
      { subject, tags: committed.payload.tags, rev: 1, last_op_id: committed.op_id },
    ])
  })

  test('整庫備份角色能讀教師快速標籤及同筆操作的本文與收據', async () => {
    const instance = database()
    const { client } = instance
    const owner = otherTeacher()
    const target = await addClass(client, { owner })
    const ordinary = adjustment(target)
    const operation = save(target, ['測試備份私有標籤'])
    expect(await submit(client, ordinary, owner)).toMatchObject({ status: 'committed' })
    const receipt = await submit(client, operation, owner)
    expect(receipt).toMatchObject({ status: 'committed' })
    const backup = await connectAsRole(instance, 'ppt_backup')
    try {
      expect(await tagsOf(backup, owner)).toEqual([
        { subject, tags: operation.payload.tags, rev: 1, last_op_id: operation.op_id },
      ])
      const { rows } = await backup.query(
        'SELECT op_id, payload, receipt FROM ppt.operations WHERE class_id = $1', [target.classId])
      expect(rows).toContainEqual({ op_id: operation.op_id, payload: operation.payload, receipt })
      expect(rows).toContainEqual(expect.objectContaining({ op_id: ordinary.op_id, payload: ordinary.payload }))
    } finally { await backup.end() }
  })

  test('正式與增量安裝保留舊收據與新資料，重套及缺前置回滾', async () => {
    const fresh = database()
    const legacy = await openTestDatabase(undefined, async client => {
      for (const file of (await readdir(sql)).filter(file => file.endsWith('.sql') && file < migration).sort()) {
        await client.query(await readFile(new URL(file, sql), 'utf8'))
      }
    })
    try {
      const script = await readFile(new URL(migration, sql), 'utf8')
      const migrate = async client => {
        await client.query('SET ROLE ppt_owner')
        try { await client.query(script) } finally { await client.query('RESET ROLE') }
      }
      async function exercise(client, upgrade) {
        const target = await addClass(client, { owner: otherTeacher() })
        const { rows: [{ teacher_id: id }] } = await client.query(
          'SELECT teacher_id FROM ppt.class_ownership WHERE class_id = $1', [target.classId])
        const actor = { kind: 'teacher', id }
        const assessment = { ...save(target), type: 'comment_assessment.save', payload: {
          student_id: target.studentId, semester: '114-2', respect_1: '完全符合',
        } }
        const old = [saveComment(target, { observation: '測試觀察' }), assessment,
          setSetting(target.classId, 'schoolCommentClass', { grade: 1, classNum: 2 })]
        const receipts = []
        for (const operation of old) receipts.push(await submit(client, operation, actor))
        expect(receipts.map(r => r.code)).toEqual(['OK', 'OK', 'OK'])
        const seq = await classSequence(client, target.classId)
        if (upgrade) {
          await migrate(client)
          const later = (await readdir(sql)).filter(file => file.endsWith('.sql') && file > migration).sort()
          await client.query('SET ROLE ppt_owner')
          try {
            for (const file of later) await client.query(await readFile(new URL(file, sql), 'utf8'))
          } finally { await client.query('RESET ROLE') }
        }
        expect(await classSequence(client, target.classId)).toBe(seq)
        for (const [index, operation] of old.entries()) {
          expect(await submit(client, operation, actor)).toEqual({ ...receipts[index], replayed: true })
        }
        const nextAssessment = { ...assessment, op_id: randomUUID(), expect: { rev: 1 },
          payload: { ...assessment.payload, respect_1: '大部分符合' } }
        const newOldReceipts = [
          await submit(client, saveComment(target, { observation: '測試新觀察' }, { rev: 1 }), actor),
          await submit(client, nextAssessment, actor),
          await submit(client, setSetting(target.classId, 'schoolCommentClass', { grade: 2, classNum: 1 }, { rev: 1 }), actor),
        ]
        expect(newOldReceipts.map(r => r.code)).toEqual(['OK', 'OK', 'OK'])
        const tag = save(target, ['測試遷移'])
        const tagReceipt = await submit(client, tag, actor)
        expect(tagReceipt).toMatchObject({ code: 'OK' })
        await migrate(client)
        expect(await tagsOf(client, actor)).toEqual([{ subject, tags: tag.payload.tags, rev: 1, last_op_id: tag.op_id }])
        expect(await submit(client, tag, actor)).toEqual({ ...tagReceipt, replayed: true })
        const acl = (await client.query(`
          SELECT role, has_table_privilege(role, 'ppt.teacher_comment_tags', 'SELECT') AS readable,
            has_table_privilege(role, 'ppt.teacher_comment_tags', 'INSERT,UPDATE,DELETE') AS writable,
            has_function_privilege(role, 'ppt.apply_operation(jsonb,jsonb,timestamptz)', 'EXECUTE') AS applicable
          FROM unnest(ARRAY['ppt_web','ppt_backup','ppt_agent']) role ORDER BY role
        `)).rows
        const constraints = (await client.query(`
          SELECT conname, pg_get_constraintdef(oid) AS definition
          FROM pg_constraint WHERE conrelid = 'ppt.teacher_comment_tags'::regclass ORDER BY conname
        `)).rows
        const functions = (await client.query(`
          SELECT pg_get_functiondef(p.oid) AS definition, p.proacl::text AS acl
          FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname = 'ppt' AND (
            p.proname LIKE '%comment_quick_tags%' OR p.proname LIKE '%before_assessment%'
            OR p.proname IN ('operation_definition', 'check_operation_input_and_target', 'apply_operation')
          ) ORDER BY p.proname
        `)).rows
        return { acl, constraints, functions }
      }
      const upgraded = await exercise(legacy.client, true)
      expect(await exercise(fresh.client, false)).toEqual(upgraded)
      expect(upgraded.acl).toEqual(['ppt_agent', 'ppt_backup', 'ppt_web'].map(role => ({
        role, readable: role !== 'ppt_agent', writable: false, applicable: false,
      })))
      await legacy.client.query('DROP FUNCTION ppt.operation_definition_before_comment_quick_tags(jsonb)')
      await expect(migrate(legacy.client)).rejects.toThrow()
      expect((await legacy.client.query('SELECT count(*)::int AS count FROM ppt.teacher_comment_tags')).rows[0].count).toBe(1)
    } finally {
      await legacy.close()
    }
  })
})
