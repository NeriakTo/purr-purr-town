import { beforeAll, expect, it, vi } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { planImport } from './import/plan.js'
import { writeImport } from './import/write.js'
import { classSnapshot } from './test-support/checks.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importDecisions, importOptions } from './test-support/import-fixtures.js'
import { schoolworkMarkers, schoolworkSource } from './test-support/import-schoolwork-fixtures.js'
import { submit } from './test-support/operations.js'
import { connectAsRole } from './test-support/roles.js'
import { setStatus } from './test-support/submissions.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班作業與繳交寫入', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function schoolworkRows(client, classId) {
    const { rows: tasks } = await client.query(
      'SELECT to_jsonb(t) AS row FROM ppt.tasks AS t WHERE class_id = $1 ORDER BY task_id', [classId],
    )
    const { rows: submissions } = await client.query(
      'SELECT * FROM ppt.submissions WHERE class_id = $1 ORDER BY task_id, student_id', [classId],
    )
    return { tasks: tasks.map(({ row }) => row), submissions }
  }

  it('直接寫入作業與繳交全部欄位，跨連線時區保留臺灣日期和來源快照', async () => {
    const source = schoolworkSource()
    const converted = convertForImport(source)
    const other = await connectAsRole(database(), 'ppt_owner')
    await owner.query("SET TIME ZONE 'Pacific/Honolulu'")
    await other.query("SET TIME ZONE 'Asia/Taipei'")
    try {
      const result = await importConvertedClass(owner, converted, importOptions)
      const classId = result.class_id
      expect(result).toMatchObject({ status: 'imported', counts: { tasks: 2, submissions: 4 } })
      const { tasks, submissions } = await schoolworkRows(other, classId)
      const [task, correction] = converted.rows.tasks
      const [explicit, pending] = converted.rows.students
      const baseTask = { class_id: classId, page_text: null, voided: false, rev: 1, last_op_id: null, subject: null }
      expect(tasks).toHaveLength(result.counts.tasks)
      expect(tasks).toEqual(expect.arrayContaining([
        {
          ...baseTask, task_id: task.id, title: schoolworkMarkers.title, task_type: '作業',
          published_on: '2026-08-01', due_on: '2026-08-03', semester: '115-1',
        },
        {
          ...baseTask, task_id: correction.id, title: '【虛構舊訂正】', task_type: '訂正',
          published_on: '2026-02-01', due_on: '2026-02-05', semester: '114-2',
        },
      ]))
      expect(submissions).toHaveLength(result.counts.submissions)
      const base = { class_id: classId, rev: 1, basis_rev: 1, assignment_active: true, last_op_id: null }
      expect(submissions).toEqual(expect.arrayContaining([
        { ...base, task_id: task.id, student_id: explicit.id, status: 'on_time', legacy_status_at_import: 'on_time' },
        { ...base, task_id: correction.id, student_id: explicit.id, status: 'leave', legacy_status_at_import: 'leave' },
        { ...base, task_id: task.id, student_id: pending.id, status: 'pending', legacy_status_at_import: 'pending' },
        { ...base, task_id: correction.id, student_id: pending.id, status: 'pending', legacy_status_at_import: 'pending' },
      ]))
      expect(await schoolworkRows(owner, classId)).toEqual({ tasks, submissions })

      const { rows } = await other.query(`
        SELECT c.cutover_date::text, b.source_snapshot, b.converter_notices
        FROM ppt.classes AS c JOIN ppt.migration_batches AS b USING (class_id) WHERE c.class_id = $1
      `, [classId])
      const orphan = {
        code: 'ORPHAN_TASK_STATUS',
        path: '/data/logs/0/status/' + schoolworkMarkers.student + '/' + schoolworkMarkers.deletedTask,
        value: {
          day: '2026-08-03', legacy_student_id: schoolworkMarkers.student,
          task_key: schoolworkMarkers.deletedTask, status: 'missing',
        },
      }
      expect(rows).toEqual([{
        cutover_date: importDecisions.cutoverDate, source_snapshot: source, converter_notices: result.notices,
      }])
      expect(result.notices).toContainEqual(orphan)
      expect(result.notices.filter(({ code }) => code === 'UNKNOWN_ASSIGNMENT_LIST')).toHaveLength(2)
    } finally {
      await owner.query('RESET TIME ZONE')
    }
  })

  it.each([[0], [2]])('有 %s 筆作業、沒有繳交時照實回傳筆數', async taskCount => {
    const source = schoolworkSource()
    source.data.logs[0].tasks.splice(taskCount)
    source.data.logs[0].status = {}
    const result = await importConvertedClass(owner, convertForImport(source), importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { tasks: taskCount, submissions: 0 } })
    const { tasks, submissions } = await schoolworkRows(owner, result.class_id)
    expect(tasks).toHaveLength(taskCount)
    expect(submissions).toEqual([])
  })

  it('預檢拒絕非法截止日後，所有表該班零列', async () => {
    const source = schoolworkSource()
    source.data.logs[0].tasks[0].dueDate = '2026-02-30'
    const result = await importConvertedClass(owner, convertForImport(source), importOptions)
    expect(result).toMatchObject({ status: 'rejected', counts: {}, errors: [{ code: 'INVALID_TASK_DUE_ON' }] })
    await expectNoClassRows(owner, result.class_id)
  })

  it('兩張表各跨過 500 列批寫界線，首尾鍵皆寫入且回傳實寫筆數', async () => {
    const source = schoolworkSource()
    const [log] = source.data.logs
    log.tasks = Array.from({ length: 501 }, (_, index) => ({
      id: '【虛構批寫舊鍵】' + index, title: '【虛構批寫標題】' + index, type: '作業',
    }))
    log.status = { [schoolworkMarkers.student]: {} }
    const converted = convertForImport(source)
    const client = { query: vi.fn((...args) => owner.query(...args)) }
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { tasks: 501, submissions: 501 } })
    const rows = await schoolworkRows(owner, result.class_id)
    for (const table of ['tasks', 'submissions']) {
      const inserts = client.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO ppt.' + table))
      expect(inserts).toHaveLength(2)
      expect(rows[table].map(({ task_id }) => task_id)).toEqual(converted.rows.tasks.map(({ id }) => id).sort())
    }
  })

  it('作業寫入後繳交外鍵失敗，整班所有表退回零列', async () => {
    const plan = planImport(convertForImport(schoolworkSource()), importOptions)
    expect(plan.errors).toEqual([])
    plan.submissions[0].student_id = '【虛構不存在學生】'
    const client = {
      async query(sql, ...args) {
        if (sql.includes('INSERT INTO ppt.submissions')) {
          const { tasks } = await schoolworkRows(owner, plan.class_id)
          expect(tasks).toHaveLength(2)
        }
        return owner.query(sql, ...args)
      },
    }
    await expect(writeImport(client, plan)).rejects.toMatchObject({ code: '23503' })
    await expectNoClassRows(owner, plan.class_id)
  })

  it.each(['active', 'archived'])('依 %s 班級狀態承接或拒絕首筆 OP-14', async classStatus => {
    const converted = convertForImport(schoolworkSource())
    const result = await importConvertedClass(owner, converted, { ...importOptions, classStatus })
    expect(result).toMatchObject({ status: 'imported' })
    const { task_id: taskId, student_id: studentId } = converted.rows.submissions.find(({ present }) => !present)
    const op = setStatus({ classId: result.class_id, taskId, studentId }, 'on_time', { rev: 1 })
    const receipt = await submit(owner, op)
    const { submissions } = await schoolworkRows(owner, result.class_id)
    const row = submissions.find(item => item.task_id === taskId && item.student_id === studentId)
    if (classStatus === 'active') {
      expect(receipt.status).toBe('committed')
      expect(receipt.changes).toHaveLength(2)
      expect(receipt.changes).toEqual(expect.arrayContaining([
        expect.objectContaining({ entity: 'submission', prev_rev: 1, prev_basis_rev: 1, rev: 2, basis_rev: 2 }),
        expect.objectContaining({
          entity: 'account', key: { student_id: studentId },
          prev_value: { balance: 0, total_earned: 0 }, value: { balance: 50, total_earned: 50 },
        }),
      ]))
      expect(row).toMatchObject({ status: 'on_time', legacy_status_at_import: 'pending', rev: 2, basis_rev: 2, last_op_id: op.op_id })
      const { rows } = await owner.query(`
        SELECT e.event, e.rule_rev, t.rule_rev AS transaction_rule_rev, t.amount, t.kind,
          e.rule_id = ppt.class_default_id(e.class_id, 'rule', 'daily_quest.complete') AS default_rule,
          t.rule_id = e.rule_id AS same_rule
        FROM ppt.effects AS e
        JOIN ppt.transactions AS t ON t.class_id = e.class_id AND t.transaction_id = e.root_transaction_id
        WHERE e.class_id = $1 AND e.student_id = $2 AND e.created_op_id = $3 AND t.op_id = $3
      `, [result.class_id, studentId, op.op_id])
      expect(rows).toEqual([{
        event: 'daily_quest.complete', rule_rev: 1, transaction_rule_rev: 1, amount: '50', kind: 'rule_auto',
        default_rule: true, same_rule: true,
      }])
    } else {
      expect(receipt).toMatchObject({ status: 'rejected', code: 'CLASS_ARCHIVED' })
      expect(row).toMatchObject({ status: 'pending', legacy_status_at_import: 'pending', rev: 1, basis_rev: 1, last_op_id: null })
    }
  })

  it.each([
    ['現行版同批', false, false, 'already_imported', []],
    ['現行版異批', false, true, 'rejected', ['CLASS_ALREADY_EXISTS']],
    ['前代版同批', true, false, 'rejected', ['IMPORTER_VERSION_CONFLICT']],
    ['前代版異批', true, true, 'rejected', ['IMPORTER_VERSION_CONFLICT']],
  ])('%s 重送保留整班持久資料、批次與操作紀錄', async (_label, priorVersion, changeSource, status, codes) => {
    const source = schoolworkSource()
    const converted = convertForImport(source)
    const imported = await importConvertedClass(owner, converted, importOptions)
    const { class_id: classId } = imported
    expect(imported.status).toBe('imported')

    const batchVersion = await owner.query('SELECT importer_version FROM ppt.migration_batches WHERE class_id = $1', [classId])
    if (priorVersion) {
      await database().client.query(
        'UPDATE ppt.migration_batches SET importer_version = $2 WHERE class_id = $1',
        [classId, 'v2-import-r3'],
      )
    }
    const before = await classSnapshot(owner, classId)
    if (changeSource) source.data.logs[0].tasks[0].title = '【虛構新版作業標題】'
    const retry = convertForImport(source)
    const result = await importConvertedClass(owner, retry, { ...importOptions, alias: '【虛構重送別名】' })
    const batchId = retry.rows.migration_batches[0].id
    expect(batchId === imported.batch_id).toBe(!changeSource)
    expect(result).toMatchObject({ status, class_id: classId, batch_id: batchId, counts: {} })
    expect(result.errors.map(({ code }) => code)).toEqual(codes)
    expect(await classSnapshot(owner, classId)).toBe(before)
    const { rows } = await owner.query(`
      SELECT
        (SELECT count(*)::int FROM ppt.migration_batches WHERE class_id = $1) AS batches,
        (SELECT count(*)::int FROM ppt.operations WHERE class_id = $1) AS operations,
        (SELECT count(*)::int FROM ppt.agent_calls WHERE class_id = $1) AS agent_calls
    `, [classId])
    expect(rows).toEqual([{ batches: 1, operations: 0, agent_calls: 0 }])
    expect(batchVersion.rows).toEqual([{ importer_version: 'v2-import-r8' }])
  })
})
