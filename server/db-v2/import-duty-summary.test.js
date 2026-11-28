import { beforeAll, expect, it, vi } from 'vitest'
import { runImportCli } from './import/cli.js'
import { importConvertedClass } from './import/index.js'
import { classSnapshot } from './test-support/checks.js'
import { convertDuty, dutyDecisions, dutyMarkers, dutySource } from './test-support/import-duty-fixtures.js'
import { importOptions, importSource } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('職務與值日的 CLI 白名單和匯入版本', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function run(source) {
    const stdout = { write: vi.fn() }
    const stderr = { write: vi.fn() }
    const code = await runImportCli([
      '<虛構來源檔>', '--database', database().name, '--teacher-id', importOptions.teacherId,
      '--class-status', importOptions.classStatus, '--decisions', JSON.stringify(dutyDecisions),
    ], {
      readSource: async () => source,
      openConnection: async () => ({ client: await database().connect(), close() {} }),
      stdout, stderr,
    })
    expect(stderr.write).not.toHaveBeenCalled()
    expect(stdout.write).toHaveBeenCalledTimes(1)
    const output = stdout.write.mock.calls[0][0]
    const { rows } = convertDuty(source)
    const markers = [
      ...Object.values(dutyMarkers), source.classId, ...(source.data.settings.taskTypes ?? []),
      ...rows.jobs.map(job => job.id), ...rows.students.map(student => student.id),
    ]
    for (const marker of markers) expect(output).not.toContain(marker)
    return { code, summary: JSON.parse(output) }
  }

  it('成功及核對差異只印職務和值日計數、固定差異欄名', async () => {
    const source = dutySource()
    source.data.settings.taskTypes = ['【虛構設定值】']
    const { code, summary } = await run(source)
    expect(code).toBe(0)
    const counts = { jobs: 2, daily_duties: 1, settings_entries: 6 }
    expect(summary).toMatchObject({
      status: 'imported', importer_version: 'v2-import-r8',
      converter_row_counts: { jobs: 2, job_assignments: 2, daily_duties: 1 },
      counts, verification: { ok: true, checked: counts, mismatches: [] },
    })

    const extraId = '【虛構核對主鍵】'
    await owner.query(
      "INSERT INTO ppt.jobs (class_id, job_id, title, salary, cycle) VALUES ($1, $2, $3, 1, 'once')",
      [summary.class_id, extraId, dutyMarkers.title],
    )
    await owner.query("UPDATE ppt.daily_duties SET student_ids = '[]' WHERE class_id = $1", [summary.class_id])
    const different = await run(source)
    expect(different.code).toBe(1)
    expect(different.summary).toMatchObject({
      status: 'already_imported', counts: {},
      verification: { ok: false, mismatch_count: 2 },
    })
    expect(different.summary.verification.mismatches).toEqual([
      { table: 'daily_duties', field: 'student_ids', kind: 'different' },
      { table: 'jobs', field: null, kind: 'extra' },
    ])
    expect(JSON.stringify(different.summary)).not.toContain(extraId)
  })

  it('拒絕重複指派時遮罩路徑中的職務舊鍵', async () => {
    const source = dutySource()
    source.data.settings.jobAssignments[dutyMarkers.jobId].push(dutyMarkers.studentId)
    const { code, summary } = await run(source)
    expect(code).toBe(1)
    expect(summary).toMatchObject({
      status: 'rejected', counts: {}, verification: null,
      error_counts: { DUPLICATE_IMPORTED_JOB_ASSIGNEE: 1 },
      error_paths: ['/data/settings/jobAssignments/*/2'],
    })
  })

  it('缺職務來源計數為零，三列預設都計入實寫及核對', async () => {
    const { code, summary } = await run(importSource())
    expect(code).toBe(0)
    expect(summary).toMatchObject({
      converter_row_counts: { jobs: 0, job_assignments: 0, daily_duties: 0 },
      counts: { jobs: 3, daily_duties: 0 }, verification: { checked: { jobs: 3, daily_duties: 0 } },
    })
  })

  it.each([false, true])('r7 已有批次時拒絕 r8，批次是否改動為 %s', async changeBatch => {
    const source = dutySource()
    const converted = convertDuty(source)
    const first = await importConvertedClass(owner, converted, importOptions)
    expect(first.status).toBe('imported')
    await owner.query("UPDATE ppt.migration_batches SET importer_version = 'v2-import-r7' WHERE class_id = $1", [first.class_id])
    const before = await classSnapshot(owner, first.class_id)
    if (changeBatch) source.data.settings.dailyDuty.paid = true
    const replay = convertDuty(source)
    expect(replay.rows.migration_batches[0].id === first.batch_id).toBe(!changeBatch)
    expect(await importConvertedClass(owner, replay, importOptions)).toMatchObject({
      status: 'rejected', counts: {}, errors: [{ code: 'IMPORTER_VERSION_CONFLICT', value: 'v2-import-r7' }],
    })
    expect(await classSnapshot(owner, first.class_id)).toBe(before)
  })

  it('r8 同版同批重送零寫入，同版異批回已存在', async () => {
    const source = dutySource()
    const converted = convertDuty(source)
    const first = await importConvertedClass(owner, converted, importOptions)
    expect(first.status).toBe('imported')
    const { rows } = await owner.query('SELECT importer_version FROM ppt.migration_batches WHERE class_id = $1', [first.class_id])
    expect(rows).toEqual([{ importer_version: 'v2-import-r8' }])
    const before = await classSnapshot(owner, first.class_id)
    expect(await importConvertedClass(owner, converted, importOptions)).toMatchObject({ status: 'already_imported', counts: {} })
    source.data.settings.dailyDuty.paid = true
    expect(await importConvertedClass(owner, convertDuty(source), importOptions)).toMatchObject({
      status: 'rejected', counts: {}, errors: [{ code: 'CLASS_ALREADY_EXISTS' }],
    })
    expect(await classSnapshot(owner, first.class_id)).toBe(before)
  })
})
