import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { expectedFields, expectedKeys } from '../../src/revamp/comments/comment-assessment.test-helper.js'
import { openTestDatabase } from './test-support/database.js'
import { authorizeAgent } from './test-support/agent.js'
import { setClassStatus } from './test-support/class-student-group.js'
import { applyComment, commentApplyId, commentRow, generatedComment, lockComment, requestComment, saveComment, system } from './test-support/comments.js'
import { addClass, submit } from './test-support/operations.js'
import { commitOperation, operation } from './test-support/schoolwork.js'
import { setSetting } from './test-support/settings.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const migrationFile = '998-comment-assessments.sql'
const sqlPath = new URL('./sql/', import.meta.url)
const entity = 'comment_assessment'
const settingKey = 'schoolCommentClass'
const targetKey = target => ({ student_id: target.studentId, semester: target.semester ?? '114-2' })
const save = (target, fields = { respect_1: '完全符合' }, version = { rev: 0 }) =>
  operation(target.classId, entity + '.save', { ...targetKey(target), ...fields }, version)
const rowOf = async (client, target) => (await client.query(
  'SELECT rev, last_op_id, fields FROM ppt.comment_assessments WHERE class_id = $1 AND student_id = $2 AND semester = $3',
  [target.classId, target.studentId, targetKey(target).semester],
)).rows[0]

async function testClass(client, options) {
  const target = await addClass(client, options)
  await client.query("UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [target.classId])
  return target
}

describeDatabase('評量與學校班級設定 SQL', () => {
  const database = useTestDatabase()

  test('新庫可寫 35 欄、逐欄清空、重送一次、版本拒收與兩種前置條件', async () => {
    const { client } = database()
    const target = await testClass(client)
    const first = save(target, expectedFields)
    const receipt = await commitOperation(client, first)
    expect(receipt.changes).toEqual([{
      entity, key: targetKey(target), prev_rev: 0, rev: 1, last_op_id: first.op_id,
      prev_value: null, value: expectedFields,
    }])
    expect(await submit(client, first)).toEqual({ ...receipt, replayed: true })
    const stale = await submit(client, save(target, { school_service: '測試過期' }))
    expect(stale).toMatchObject({ code: 'STALE_STATE', current: { rev: 1, value: expectedFields } })
    const expected = { ...expectedFields }
    let version = { after_op: first.op_id }
    for (const [index, field] of expectedKeys.entries()) {
      const patch = save(target, { [field]: '' }, version)
      const next = await commitOperation(client, patch)
      expect(next.changes[0]).toMatchObject({
        prev_rev: index + 1, rev: index + 2, prev_value: { [field]: expected[field] }, value: { [field]: '' },
      })
      expected[field] = ''
      expect(await rowOf(client, target)).toEqual({ rev: index + 2, last_op_id: patch.op_id, fields: expected })
      version = { rev: index + 2 }
    }
    const before = await rowOf(client, target)
    const noop = await commitOperation(client, save(target, { respect_1: '' }, version))
    expect(noop).toMatchObject({ result: { noop: true }, changes: [{ prev_rev: before.rev, rev: before.rev, prev_value: {}, value: {} }] })
    expect(await rowOf(client, target)).toEqual(before)
  })

  test('跨學生、班級、學期的版本不能互用，非教師和他班身分拒收', async () => {
    const { client } = database()
    const first = await testClass(client, { students: ['enrolled', 'enrolled'] })
    const stranger = { kind: 'teacher', id: randomUUID() }
    const neighbor = await testClass(client, { owner: stranger })
    const prior = save(first)
    await commitOperation(client, prior)
    for (const target of [{ ...first, semester: '115-1' }, { ...first, studentId: first.studentIds[1] }]) {
      expect(await submit(client, save(target, undefined, { after_op: prior.op_id }))).toMatchObject({ code: 'STALE_STATE' })
      await commitOperation(client, save(target))
      expect((await rowOf(client, target)).rev).toBe(1)
    }
    expect(await submit(client, save(neighbor))).toMatchObject({ code: 'CLASS_FORBIDDEN' })
    expect(await submit(client, save({ ...first, studentId: neighbor.studentId }))).toMatchObject({ code: 'NOT_FOUND' })
    const invalidActor = { ...save(first), op_id: commentApplyId(randomUUID()) }
    expect(await submit(client, invalidActor, system)).toMatchObject({ code: 'FORBIDDEN_ROLE' })
    expect(await rowOf(client, neighbor)).toBeUndefined()
    await commitOperation(client, setClassStatus(first.classId, 'archived'))
    expect(await submit(client, save(first, { respect_1: '' }, { rev: 1 }))).toMatchObject({ code: 'CLASS_ARCHIVED' })
  })

  test.each([
    { respect_1: '保留' }, { respect_1: 1 }, { respect_6: '' }, { respect_suggestion: false },
    { group_activity: null }, { semester: '114-3', respect_1: '' }, { student_id: '', respect_1: '' }, {},
  ])('SQL 拒收無效評量欄 %j', async fields => {
    const { client } = database()
    const target = await testClass(client)
    expect(await submit(client, save(target, fields))).toMatchObject({ code: 'INVALID_PAYLOAD' })
    expect(await rowOf(client, target)).toBeUndefined()
  })

  test.each([['\\u0000', '22P05'], ['\\ud800', '22P02']])('資料庫拒絕無法存成 JSONB 的字元 %s', async (escape, code) => {
    const { client } = database()
    const target = await testClass(client)
    const op = save(target, { group_activity: '測試替換' })
    await expect(submit(client, JSON.stringify(op).replace('測試替換', escape)))
      .rejects.toMatchObject({ code })
    expect(await rowOf(client, target)).toBeUndefined()
  })

  test('評量列僅網站與備份可讀，寫入須走教師操作，代理檢視不含教師內容', async () => {
    const { client } = database()
    const target = await testClass(client)
    const assessment = save(target, { school_service: '測試私有紀錄' })
    await authorizeAgent(client, target.classId)
    await commitOperation(client, assessment)
    const { rows } = await client.query(`
      SELECT role,
        has_table_privilege(role_oid, 'ppt.comment_assessments', 'SELECT') AS readable,
        has_table_privilege(role_oid, 'ppt.comment_assessments', 'INSERT,UPDATE,DELETE') AS writable,
        has_function_privilege(role_oid, 'ppt.apply_comment_assessment(jsonb)', 'EXECUTE') AS applicable
      FROM unnest(ARRAY['ppt_web','ppt_backup','ppt_agent','public']) AS role
      CROSS JOIN LATERAL (SELECT CASE WHEN role = 'public' THEN 0::oid ELSE to_regrole(role)::oid END AS role_oid) AS acl
    `)
    expect(rows).toEqual([
      { role: 'ppt_web', readable: true, writable: false, applicable: false },
      { role: 'ppt_backup', readable: true, writable: false, applicable: false },
      { role: 'ppt_agent', readable: false, writable: false, applicable: false },
      { role: 'public', readable: false, writable: false, applicable: false },
    ])
    expect((await client.query('SELECT payload, receipt, expect FROM ppt_agent.operations WHERE op_id = $1',
      [assessment.op_id])).rows).toEqual([{ payload: null, receipt: null, expect: null }])
  })

  test('生成前後插入評量維持評語版號、鎖定和 OP-47 的確認結果', async () => {
    const { client } = database()
    const target = await testClass(client)
    await commitOperation(client, saveComment(target, { observation: '測試觀察', comment: '測試鎖定' }))
    await commitOperation(client, lockComment(target, { comment_locked: true, motto_locked: false }, { rev: 1 }))
    const before = await commentRow(client, target)
    const assessment = save(target)
    await commitOperation(client, assessment)
    expect(await commentRow(client, target)).toEqual(before)
    const request = requestComment(target, { rev: 2 })
    await commitOperation(client, request)
    const generating = await commentRow(client, target)
    await commitOperation(client, save(target, { group_activity: '測試生成中' }, { after_op: assessment.op_id }))
    expect(await commentRow(client, target)).toEqual(generating)
    const result = await submit(client, applyComment(target, request.op_id), system)
    expect(result).toMatchObject({ status: 'committed', result: { superseded: false, written: ['motto'] },
      changes: [{ entity: 'comment', prev_rev: 3, rev: 4 }] })
    const applied = await commentRow(client, target)
    await commitOperation(client, save(target, { group_activity: '測試晚到' }, { rev: 2 }))
    expect(await commentRow(client, target)).toEqual(applied)
    expect(applied).toMatchObject({ observation: '測試觀察', comment: '測試鎖定', motto: generatedComment.motto,
      locked_comment: true, generation_status: 'idle' })
  })

  test('雙值同鍵、部分與清空可存，原未知鍵、錯誤值及過期版本維持拒收', async () => {
    const { client } = database()
    const first = await testClass(client)
    const second = await testClass(client)
    const invalidValues = [{}, { grade: 1 }, { grade: 1, classNum: 2, other: null }, null,
      { grade: '1', classNum: 30 }, { grade: 0, classNum: 1 }, { grade: 7, classNum: 1 },
      { grade: 1.5, classNum: 1 }, { grade: 6, classNum: 31 }, { grade: null, classNum: 0 },
      { grade: 1, classNum: false }]
    for (const value of invalidValues) {
      expect(await submit(client, setSetting(first.classId, settingKey, value))).toMatchObject({ code: 'INVALID_PAYLOAD' })
    }
    const initial = { grade: 6, classNum: null }
    await commitOperation(client, setSetting(first.classId, settingKey, initial))
    const other = await commitOperation(client, setSetting(second.classId, settingKey, { grade: 1, classNum: 30 }))
    expect(other.changes[0]).toMatchObject({ prev_rev: 0, rev: 1, value: { value: { grade: 1, classNum: 30 } } })
    expect(await submit(client, setSetting(first.classId, settingKey, { grade: 6, classNum: 1 })))
      .toMatchObject({ code: 'STALE_STATE', current: { value: { value: initial }, rev: 1 } })
    const cleared = await commitOperation(client, setSetting(first.classId, settingKey, { grade: null, classNum: null }, { rev: 1 }))
    expect(cleared.changes[0]).toMatchObject({ rev: 2, prev_value: { value: initial }, value: { value: { grade: null, classNum: null } } })
    expect(await submit(client, setSetting(first.classId, 'unknownSetting', initial))).toMatchObject({ code: 'INVALID_PAYLOAD' })
  })

  test('舊庫增量安裝兩次、保留評語設定及操作，再走原提交入口', async () => {
    const legacy = await openTestDatabase(undefined, async client => {
      for (const file of (await readdir(sqlPath)).filter(name => name.endsWith('.sql') && name < migrationFile).sort()) {
        await client.query(await readFile(new URL(file, sqlPath), 'utf8'))
      }
    })
    try {
      const { client } = legacy
      const target = await testClass(client)
      const oldComment = saveComment(target, { observation: '測試舊觀察', comment: '測試舊評語' })
      const oldSetting = setSetting(target.classId, 'currentSemester', '114-2')
      await commitOperation(client, oldComment)
      await commitOperation(client, oldSetting)
      const before = await commentRow(client, target)
      const migration = await readFile(new URL(migrationFile, sqlPath), 'utf8')
      await client.query('SET ROLE ppt_owner')
      try {
        await client.query(migration)
        await client.query(migration)
      } finally {
        await client.query('RESET ROLE')
      }
      expect(await rowOf(client, target)).toBeUndefined()
      expect(await commentRow(client, target)).toEqual(before)
      expect((await client.query('SELECT value FROM ppt.settings_entries WHERE class_id = $1 AND key = $2',
        [target.classId, 'currentSemester'])).rows).toEqual([{ value: '114-2' }])
      for (const op of [oldComment, oldSetting]) expect(await submit(client, op)).toMatchObject({ status: 'committed', replayed: true })
      await commitOperation(client, save(target))
      await commitOperation(client, setSetting(target.classId, settingKey, { grade: 1, classNum: 1 }))
    } finally {
      await legacy.close()
    }
  })
})
