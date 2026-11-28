import { expect, it } from 'vitest'
import { planImport } from './import/plan.js'
import { convertDuty, dutyCutover, dutyMarkers, dutySource, fixtureJob, previousDutyDay } from './test-support/import-duty-fixtures.js'
import { importOptions, importSource } from './test-support/import-fixtures.js'

const planSource = source => planImport(convertDuty(source), importOptions)
const jobPath = '/data/settings/jobs'
const dutyPath = '/data/settings/dailyDuty'
const assignmentPath = '/data/settings/jobAssignments/' + dutyMarkers.jobId

it('缺職務補三列建班預設，明確空陣列保持零列', () => {
  const source = importSource()
  expect(planSource(source).jobs).toHaveLength(3)
  expect(planSource(source).jobs.map(({ origin, assignee_ids }) => [origin, assignee_ids])).toEqual(Array(3).fill(['op', []]))
  source.data.settings.jobs = []
  expect(planSource(source).jobs).toEqual([])
})

it('來源職務沿用穩定編號與指派順序，零薪資及可缺欄原樣對照', () => {
  const source = dutySource()
  source.data.settings.jobs[0].salary = 0
  delete source.data.settings.jobs[0].icon
  delete source.data.settings.jobs[0].category
  source.data.settings.jobs[1].id = 'job_class_leader'
  const converted = convertDuty(source)
  const plan = planImport(converted, importOptions)
  const [first, second] = converted.rows.students
  expect(plan.errors).toEqual([])
  expect(plan.jobs[0]).toEqual({
    class_id: plan.class_id, job_id: converted.rows.jobs[0].id, title: dutyMarkers.title,
    salary: 0, cycle: 'once', icon: null, category: null, disabled: false,
    assignee_ids: [second.id, first.id], origin: 'migration', rev: 1, last_op_id: null,
  })
  expect(plan.jobs[1]).toMatchObject({ job_id: converted.rows.jobs[1].id, origin: 'migration', assignee_ids: [] })
  expect(plan.dutyJobSetting).toEqual({
    class_id: plan.class_id, key: 'dutyJobId', value: converted.rows.jobs[0].id, rev: 1, last_op_id: null,
  })
})

it.each([
  ['salary', -1], ['salary', 100001], ['salary', 1.5], ['salary', '2'], ['salary', null],
  ['title', undefined], ['title', ''], ['title', '職'.repeat(101)], ['cycle', undefined],
  ['icon', null], ['icon', 42],
])('不合法職務欄 %s 定位來源 %#', (field, value) => {
  const source = importSource()
  const job = fixtureJob({ [field]: value })
  if (value === undefined) delete job[field]
  source.data.settings.jobs = [job]
  expect(planSource(source).errors).toEqual([{ code: 'INVALID_IMPORTED_JOB', path: jobPath + '/0/' + field, value }])
})

it.each([
  [{ jobs: null }, 'INVALID_ARRAY', jobPath],
  [{ jobs: [fixtureJob({ cycle: 'yearly' })] }, 'UNKNOWN_JOB_CYCLE', jobPath + '/0/cycle'],
  [{ jobs: [fixtureJob({ category: null })] }, 'UNKNOWN_JOB_CATEGORY', jobPath + '/0/category'],
  [{ jobs: [fixtureJob(), fixtureJob()] }, 'DUPLICATE_LEGACY_ID', jobPath],
  [{ jobAssignments: { missing: [dutyMarkers.studentId] } }, 'ORPHAN_JOB', '/data/settings/jobAssignments/missing/0'],
  [{ jobAssignments: { [dutyMarkers.jobId]: ['missing'] } }, 'ORPHAN_STUDENT', assignmentPath + '/0'],
  [{ dailyDuty: { studentIds: ['missing'] } }, 'ORPHAN_STUDENT', dutyPath + '/studentIds/0'],
  [{ dailyDuty: { studentIds: null } }, 'INVALID_ARRAY', dutyPath + '/studentIds'],
  [{ dailyDuty: null }, 'INVALID_OBJECT', dutyPath],
  [{ dutyJobId: 'missing' }, 'ORPHAN_JOB', '/data/settings/dutyJobId'],
])('保留轉換器就緒拒絕 %#', (patch, code, path) => {
  const source = dutySource()
  Object.assign(source.data.settings, patch)
  const converted = convertDuty(source)
  expect(converted.errors).toContainEqual(expect.objectContaining({ code, path }))
  expect(planImport(converted, importOptions).errors).toMatchObject([{ code: 'NOT_READY_FOR_IMPORT' }])
})

it('拒絕重複指派，以及未指向對照目標的學生和職務', () => {
  const source = dutySource()
  source.data.settings.jobAssignments[dutyMarkers.jobId] = Array(2).fill(dutyMarkers.studentId)
  const converted = convertDuty(source)
  expect(planImport(converted, importOptions).errors).toMatchObject([
    { code: 'DUPLICATE_IMPORTED_JOB_ASSIGNEE', path: assignmentPath + '/1' },
  ])
  converted.rows.job_assignments[0].student_id = 'foreign-student'
  converted.rows.job_assignments[1].job_id = 'foreign-job'
  expect(planImport(converted, importOptions).errors).toMatchObject([
    { code: 'INVALID_IMPORTED_JOB_ASSIGNEE', path: assignmentPath + '/0' },
    { code: 'INVALID_IMPORTED_JOB_REFERENCE', path: assignmentPath + '/1' },
  ])
})

it('跨班學生列、重複職務主鍵與多筆值日均拒絕', () => {
  const converted = convertDuty(dutySource())
  converted.rows.jobs[1].id = converted.rows.jobs[0].id
  converted.rows.daily_duties.push(structuredClone(converted.rows.daily_duties[0]))
  expect(planImport(converted, importOptions).errors).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'DUPLICATE_IMPORTED_JOB', path: jobPath + '/1' }),
    expect.objectContaining({ code: 'INVALID_IMPORTED_DUTY', path: dutyPath }),
  ]))
  converted.rows.students[0].class_id = 'foreign-class'
  expect(planImport(converted, importOptions).errors).toMatchObject([{ code: 'CLASS_ID_MISMATCH', path: '/data/students/0' }])
})

it('值日保留切換日前存檔日與名單順序，已付只留快照', () => {
  const source = dutySource(previousDutyDay)
  source.data.settings.dailyDuty.paid = true
  const converted = convertDuty(source)
  const plan = planImport(converted, importOptions)
  const [first, second] = converted.rows.students
  expect(plan.errors).toEqual([])
  expect(plan.daily_duties).toEqual([{
    class_id: plan.class_id, duty_date: previousDutyDay, student_ids: [second.id, first.id], rev: 1, last_op_id: null,
  }])
  expect(plan.batch.source_snapshot.data.settings.dailyDuty).toEqual(source.data.settings.dailyDuty)
})

it.each([
  [undefined, 0], [{ date: null, studentIds: [], paid: false }, 0], [{}, 0],
  [{ date: dutyCutover }, 1], [{ date: dutyCutover, studentIds: [] }, 1],
])('值日空白及個別缺欄依預設對照 %#', (dailyDuty, count) => {
  const source = importSource()
  if (dailyDuty !== undefined) source.data.settings.dailyDuty = dailyDuty
  const plan = planSource(source)
  expect(plan.errors).toEqual([])
  expect(plan.daily_duties).toEqual(count ? [{
    class_id: plan.class_id, duty_date: dutyCutover, student_ids: [], rev: 1, last_op_id: null,
  }] : [])
})

it.each([
  [{ date: '2026-02-29' }, 'date'], [{ date: '0000-01-01' }, 'date'],
  [{ date: '2026-11-24T00:00:00Z' }, 'date'], [{ date: '' }, 'date'],
  [{ studentIds: [dutyMarkers.studentId] }, 'date'], [{ date: null, paid: true }, 'date'],
  [{ date: dutyCutover, paid: 'false' }, 'paid'],
])('不合法值日欄定位來源 %#', (dailyDuty, field) => {
  const source = dutySource()
  source.data.settings.dailyDuty = dailyDuty
  expect(planSource(source).errors).toMatchObject([{ code: 'INVALID_IMPORTED_DUTY', path: dutyPath + '/' + field }])
})

it('拒絕重複值日學生及未指向本班目標的學生', () => {
  const source = dutySource()
  source.data.settings.dailyDuty.studentIds = Array(2).fill(dutyMarkers.studentId)
  const converted = convertDuty(source)
  expect(planImport(converted, importOptions).errors).toMatchObject([
    { code: 'DUPLICATE_IMPORTED_DUTY_STUDENT', path: dutyPath + '/studentIds/1' },
  ])
  converted.rows.daily_duties[0].raw.studentIds = ['foreign-student']
  expect(planImport(converted, importOptions).errors).toMatchObject([
    { code: 'INVALID_IMPORTED_DUTY_STUDENT', path: dutyPath + '/studentIds/0' },
  ])
})

it('值日職務缺鍵保持缺列，明確空值保持 JSON null 計畫', () => {
  const source = importSource()
  expect(planSource(source).dutyJobSetting).toBeNull()
  source.data.settings.dutyJobId = null
  expect(planSource(source).dutyJobSetting).toEqual({
    class_id: planSource(source).class_id, key: 'dutyJobId', value: null, rev: 1, last_op_id: null,
  })
})

it('保留數字來源鍵與轉換器的字串比對', () => {
  const source = dutySource()
  const { settings, students } = source.data
  students[0].id = 72
  settings.jobs[0].id = 19
  settings.jobAssignments = { 19: [72] }
  settings.dailyDuty.studentIds = ['72']
  settings.dutyJobId = 19
  const converted = convertDuty(source)
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.jobs[0].assignee_ids).toEqual([converted.rows.students[0].id])
  expect(plan.daily_duties[0].student_ids).toEqual([converted.rows.students[0].id])
  expect(plan.dutyJobSetting.value).toBe(converted.rows.jobs[0].id)
})

it.each([
  [source => { source.data.settings.dutyJobId = [dutyMarkers.jobId] },
    'INVALID_IMPORTED_DUTY_JOB', '/data/settings/dutyJobId'],
  [source => { source.data.settings.dailyDuty.studentIds = [[dutyMarkers.studentId]] },
    'INVALID_IMPORTED_DUTY_STUDENT', dutyPath + '/studentIds/0'],
  [source => { source.data.settings.jobAssignments[dutyMarkers.jobId] = [[dutyMarkers.studentId]] },
    'INVALID_IMPORTED_JOB_ASSIGNEE', assignmentPath + '/0'],
  [source => { source.data.settings.jobs[0].id = [dutyMarkers.jobId] },
    'INVALID_IMPORTED_JOB', jobPath + '/0/id'],
])('拒絕可轉成同名文字但型別不合法的來源識別碼 %#', (change, code, path) => {
  const source = dutySource()
  change(source)
  const converted = convertDuty(source)
  expect(converted.errors).toEqual([])
  expect(planImport(converted, importOptions).errors).toContainEqual(expect.objectContaining({ code, path }))
})
