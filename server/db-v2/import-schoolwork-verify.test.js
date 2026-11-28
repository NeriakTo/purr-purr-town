import { beforeAll, expect, it } from 'vitest'
import { runImportCli } from './import/cli.js'
import { importConvertedClass, verifyImportedClass } from './import/index.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importDecisions, importOptions } from './test-support/import-fixtures.js'
import { schoolworkMarkers, schoolworkSource } from './test-support/import-schoolwork-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { addSubmission } from './test-support/submissions.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班作業與繳交核對', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importSchoolwork() {
    const converted = convertForImport(schoolworkSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    return { converted, classId: result.class_id, counts: result.counts }
  }

  async function runCli(source) {
    const args = [
      '<虛構來源檔>', '--database', database().name, '--teacher-id', importOptions.teacherId,
      '--class-status', importOptions.classStatus, '--decisions', JSON.stringify(importDecisions),
    ]
    const stdout = []
    const stderr = []
    const code = await runImportCli(args, {
      readSource: async () => source,
      openConnection: async () => ({ client: await database().connect(), close() {} }),
      stdout: { write: value => stdout.push(value) },
      stderr: { write: value => stderr.push(value) },
    })
    expect(stderr).toEqual([])
    expect(stdout).toHaveLength(1)
    for (const marker of Object.values(schoolworkMarkers)) expect(stdout[0]).not.toContain(marker)
    return { code, summary: JSON.parse(stdout[0]) }
  }

  it('匯入後兩表逐欄核對零差異，另一班的作業繳交不計入', async () => {
    const { converted, counts } = await importSchoolwork()
    await importSchoolwork()
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: true, checked: { ...counts, tasks: 2, submissions: 4 }, mismatches: [],
    })
  })

  it.each([['title', '【虛構異動標題】'], ['due_on', '2026-08-10']])(
    '只回報作業 %s 單欄差異及主鍵', async (field, value) => {
      const { converted, classId, counts } = await importSchoolwork()
      const [{ id: taskId }] = converted.rows.tasks
      await owner.query(`UPDATE ppt.tasks SET ${field} = $3 WHERE class_id = $1 AND task_id = $2`, [classId, taskId, value])
      expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
        ok: false, checked: counts,
        mismatches: [{ table: 'tasks', key: { class_id: classId, task_id: taskId }, field, kind: 'different' }],
      })
    },
  )

  it('只回報少一列繳交的複合鍵且欄名為空', async () => {
    const { converted, classId, counts } = await importSchoolwork()
    const [{ task_id: taskId, student_id: studentId }] = converted.rows.submissions
    await owner.query(
      'DELETE FROM ppt.submissions WHERE class_id = $1 AND task_id = $2 AND student_id = $3',
      [classId, taskId, studentId],
    )
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: { ...counts, submissions: 3 },
      mismatches: [{
        table: 'submissions', key: { class_id: classId, task_id: taskId, student_id: studentId },
        field: null, kind: 'missing',
      }],
    })
  })

  it('只回報多一列繳交的複合鍵且欄名為空', async () => {
    const { converted, classId, counts } = await importSchoolwork()
    const [{ id: taskId }] = converted.rows.tasks
    const [, , { id: studentId }] = converted.rows.students
    await addSubmission(owner, { classId, taskId, studentId })
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: counts,
      mismatches: [{
        table: 'submissions', key: { class_id: classId, task_id: taskId, student_id: studentId },
        field: null, kind: 'extra',
      }],
    })
  })

  it('命令列只印白名單，核對不一致時只印表名、欄名與差異種類', async () => {
    const source = schoolworkSource()
    const converted = convertForImport(source)
    const classId = converted.rows.classes[0].id
    const counts = {
      classes: 1, class_ownership: 1, migration_batches: 1, students: 3, accounts: 3, transactions: 0,
      groups: 0, announcements: 0, seating: 1, comments: 0, tasks: 2, submissions: 4, effects: 0,
      rules: 6, rule_versions: 6, settings_entries: 5, products: 6, inventory_items: 0, jobs: 3, daily_duties: 0,
    }
    const first = await runCli(source)
    expect(first).toEqual({
      code: 0,
      summary: {
        database: database().name, status: 'imported', mode: 'trial', class_id: classId, batch_id: converted.rows.migration_batches[0].id,
        converter_version: converted.report.converter_version, importer_version: 'v2-import-r8',
        converter_row_counts: {
          classes: 1, students: 3, accounts: 3, transactions: 0, groups: 0, announcements: 0,
          seats: 0, comments: 0, tasks: 2, submissions: 4, effects: 0,
          rules: 0, settings_entries: 0, products: 0, inventory_items: 0, jobs: 0, job_assignments: 0, daily_duties: 0,
        },
        counts, error_counts: {}, error_paths: [],
        notice_counts: { UNKNOWN_ASSIGNMENT_LIST: 2, ORPHAN_TASK_STATUS: 1 },
        duplicate_seat_numbers: [], legacy_seat_only_count: 0, seating_source: 'default',
        verification: { ok: true, checked: counts, mismatch_count: 0, mismatches: [] },
      },
    })
    await owner.query('UPDATE ppt.tasks SET title = $3 WHERE class_id = $1 AND task_id = $2', [
      classId, converted.rows.tasks[0].id, '【虛構核對異動】',
    ])
    expect(await runCli(source)).toEqual({
      code: 1,
      summary: {
        ...first.summary, status: 'already_imported', counts: {},
        verification: {
          ok: false, checked: counts, mismatch_count: 1,
          mismatches: [{ table: 'tasks', field: 'title', kind: 'different' }],
        },
      },
    })
  })

  it('命令列拒絕未知狀態時保留固定碼並遮罩兩層舊鍵', async () => {
    const source = schoolworkSource()
    source.data.logs[0].status[schoolworkMarkers.student][schoolworkMarkers.task] = '【虛構未知狀態】'
    const { code, summary } = await runCli(source)
    expect(code).toBe(1)
    expect(summary).toMatchObject({
      status: 'rejected', counts: {}, verification: null,
      error_counts: { UNKNOWN_STATUS: 1, NOT_READY_FOR_IMPORT: 1 },
      error_paths: ['/data/logs/0/status/*/*', ''],
    })
    await expectNoClassRows(owner, summary.class_id)
  })
})
