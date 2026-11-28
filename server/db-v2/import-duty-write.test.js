import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { commitClass } from './test-support/class-create.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertDuty, dutyCutover, dutyMarkers, dutySource, fixtureJob } from './test-support/import-duty-fixtures.js'
import { importOptions, importSource } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const dutySettingSql = `
  SELECT class_id, key, value, jsonb_typeof(value) AS value_type, rev, last_op_id
  FROM ppt.settings_entries WHERE class_id = $1 AND key = 'dutyJobId'
`

describeDatabase('職務、值日及值日職務設定的匯入寫入', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  it('職務缺席時的三列業務內容與建班相同，穩定編號逐列等於 SQL 算法', async () => {
    const converted = convertDuty(importSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(converted.report.row_counts.jobs).toBe(0)
    expect(result).toMatchObject({ status: 'imported', counts: { jobs: 3, daily_duties: 0, settings_entries: 5 } })
    const fresh = await commitClass(owner)
    const details = `
      SELECT title, salary, icon, cycle, category, disabled, assignee_ids, origin, rev
      FROM ppt.jobs WHERE class_id = $1 ORDER BY salary DESC
    `
    expect((await owner.query(details, [result.class_id])).rows).toEqual((await owner.query(details, [fresh.classId])).rows)
    const codes = ['job_class_leader', 'job_health_leader', 'job_line_leader']
    const { rows: expected } = await owner.query(`
      SELECT ppt.class_default_id($1, 'job', code) AS job_id, NULL::text AS last_op_id
      FROM unnest($2::text[]) WITH ORDINALITY AS item(code, position) ORDER BY position
    `, [result.class_id, codes])
    const { rows: actual } = await owner.query(`
      SELECT job_id, last_op_id FROM ppt.jobs WHERE class_id = $1 ORDER BY salary DESC
    `, [result.class_id])
    expect(actual).toEqual(expected)
    expect((await owner.query(dutySettingSql, [result.class_id])).rows).toEqual([])
  })

  it('明確空職務清單存零列，明確空值日職務寫成 JSON null', async () => {
    const source = importSource()
    source.data.settings = { jobs: [], dutyJobId: null }
    const result = await importConvertedClass(owner, convertDuty(source), importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { jobs: 0, daily_duties: 0, settings_entries: 6 } })
    expect((await owner.query(dutySettingSql, [result.class_id])).rows).toEqual([{
      class_id: result.class_id, key: 'dutyJobId', value: null, value_type: 'null', rev: 1, last_op_id: null,
    }])
  })

  it.each([true, false])('合成班保留職務、指派及值日形狀，有舊名單為 %s', async withRoster => {
    const source = dutySource()
    const { settings, students } = source.data
    const jobCount = withRoster ? 32 : 33
    const ids = [students[2].id, students[0].id, students[1].id]
    settings.jobs = Array.from({ length: jobCount }, (_, index) => fixtureJob({
      id: 'job-fixture-' + index, title: '虛構職務 ' + index, salary: index * 11,
      cycle: index === 32 ? 'daily' : 'once',
    }))
    settings.dutyJobId = settings.jobs[1].id
    settings.jobAssignments = withRoster ? Object.fromEntries(settings.jobs.slice(0, 31).map(({ id }, index) =>
      [id, index < 24 ? ids : ids.slice(0, 2)],
    )) : {}
    if (!withRoster) settings.dailyDuty = { date: null, studentIds: [], paid: false }
    const converted = convertDuty(source)
    expect(converted.errors).toEqual([])
    const writes = []
    const client = {
      async query(sql, args) {
        const result = await owner.query(sql, args)
        const table = sql.match(/INSERT INTO ppt\.(\w+)/)?.[1]
        if (table) writes.push(table)
        return result
      },
    }
    const result = await importConvertedClass(client, converted, importOptions)
    const classId = result.class_id
    expect(result).toMatchObject({
      status: 'imported', counts: { jobs: jobCount, settings_entries: 6, daily_duties: withRoster ? 1 : 0, transactions: 0, effects: 0 },
    })
    expect(Object.keys(result.counts)).toHaveLength(20)
    expect(writes.slice(withRoster ? -3 : -2)).toEqual(withRoster ? ['jobs', 'daily_duties', 'settings_entries'] : ['jobs', 'settings_entries'])
    const { rows: jobs } = await owner.query('SELECT * FROM ppt.jobs WHERE class_id = $1 ORDER BY salary', [classId])
    const [first, second, third] = converted.rows.students.map(row => row.id)
    const orderedIds = [third, first, second]
    expect(jobs).toEqual(settings.jobs.map((job, index) => ({
      class_id: classId, job_id: converted.rows.jobs[index].id, title: job.title,
      salary: String(job.salary), icon: job.icon, cycle: job.cycle, category: job.category,
      disabled: false, origin: 'migration', rev: 1, last_op_id: null,
      assignee_ids: withRoster && index < 31 ? orderedIds.slice(0, index < 24 ? 3 : 2) : [],
    })))
    expect(jobs.reduce((count, job) => count + job.assignee_ids.length, 0)).toBe(withRoster ? 86 : 0)
    const { rows: duties } = await owner.query(`
      SELECT class_id, duty_date::text, student_ids, rev, last_op_id FROM ppt.daily_duties WHERE class_id = $1
    `, [classId])
    expect(duties).toEqual(withRoster ? [{
      class_id: classId, duty_date: dutyCutover, student_ids: [second, first], rev: 1, last_op_id: null,
    }] : [])
    expect((await owner.query(dutySettingSql, [classId])).rows).toEqual([{
      class_id: classId, key: 'dutyJobId', value: jobs[1].job_id, value_type: 'string', rev: 1, last_op_id: null,
    }])
    expect((await owner.query('SELECT balance, total_earned FROM ppt.accounts WHERE class_id = $1', [classId])).rows)
      .toEqual(Array(3).fill({ balance: '0', total_earned: '0' }))
  })

  it('切換日已付旗標留快照，匯入時無薪資或歷史薪資效果', async () => {
    const source = dutySource()
    source.data.settings.dailyDuty.paid = true
    const result = await importConvertedClass(owner, convertDuty(source), importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { daily_duties: 1, transactions: 0, effects: 0 } })
    const { rows } = await owner.query(`
      SELECT source_snapshot #> '{data,settings,dailyDuty}' AS duty FROM ppt.migration_batches WHERE class_id = $1
    `, [result.class_id])
    expect(rows).toEqual([{ duty: source.data.settings.dailyDuty }])
  })

  it.each([
    ['懸空值日職務', source => { source.data.settings.dutyJobId = 'unknown-job' }, 'NOT_READY_FOR_IMPORT'],
    ['非法職務清單', source => { source.data.settings.jobs = null }, 'NOT_READY_FOR_IMPORT'],
    ['缺職稱', source => { delete source.data.settings.jobs[0].title }, 'INVALID_IMPORTED_JOB'],
    ['缺週期', source => { delete source.data.settings.jobs[0].cycle }, 'INVALID_IMPORTED_JOB'],
    ['重複指派', source => { source.data.settings.jobAssignments[dutyMarkers.jobId].push(dutyMarkers.studentId) }, 'DUPLICATE_IMPORTED_JOB_ASSIGNEE'],
  ])('%s整班拒絕且零列', async (_case, change, code) => {
    const source = dutySource()
    change(source)
    const converted = convertDuty(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({ status: 'rejected', errors: expect.arrayContaining([expect.objectContaining({ code })]) })
    expect(result.counts).toEqual({})
    await expectNoClassRows(owner, result.class_id)
  })
})
