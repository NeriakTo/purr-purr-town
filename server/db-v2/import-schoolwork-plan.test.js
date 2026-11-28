import { expect, it, vi } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { planImport } from './import/plan.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { schoolworkMarkers, schoolworkSource } from './test-support/import-schoolwork-fixtures.js'

it('以臺灣發布日跨學期，保留舊訂正、兩種截止日與來源指派證據', () => {
  const converted = convertForImport(schoolworkSource())
  expect(converted.errors).toEqual([])
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([])
  const [task, correction] = converted.rows.tasks
  const [explicit, pending] = converted.rows.students
  const baseTask = { class_id: plan.class_id, page_text: null, voided: false, rev: 1, last_op_id: null }
  expect(plan.tasks).toEqual([
    {
      ...baseTask, task_id: task.id, title: schoolworkMarkers.title, task_type: '作業',
      published_on: '2026-08-01', due_on: '2026-08-03', semester: '115-1',
    },
    {
      ...baseTask, task_id: correction.id, title: '【虛構舊訂正】', task_type: '訂正',
      published_on: '2026-02-01', due_on: '2026-02-05', semester: '114-2',
    },
  ])
  expect(correction).toMatchObject({ correction_state: 'legacy_unlinked', original_task_id: null, assignees_known: false })
  expect(plan.notices.filter(({ code }) => code === 'UNKNOWN_ASSIGNMENT_LIST')).toEqual(
    [task, correction].map(({ source_path: path }) => ({ code: 'UNKNOWN_ASSIGNMENT_LIST', path, value: null })),
  )
  expect(converted.rows.submissions.map(({ present }) => present)).toEqual([true, true, false, false])
  const baseSubmission = { class_id: plan.class_id, rev: 1, basis_rev: 1, assignment_active: true, last_op_id: null }
  expect(plan.submissions).toEqual([
    { ...baseSubmission, task_id: task.id, student_id: explicit.id, status: 'on_time', legacy_status_at_import: 'on_time' },
    { ...baseSubmission, task_id: correction.id, student_id: explicit.id, status: 'leave', legacy_status_at_import: 'leave' },
    { ...baseSubmission, task_id: task.id, student_id: pending.id, status: 'pending', legacy_status_at_import: 'pending' },
    { ...baseSubmission, task_id: correction.id, student_id: pending.id, status: 'pending', legacy_status_at_import: 'pending' },
  ])
})

it.each([
  ['dueDate', '2026-02-30', 'INVALID_TASK_DUE_ON', '/dueDate', '2026-02-30'],
  ['title', undefined, 'INVALID_TASK_TITLE', '/title', null],
])('轉換器接受但匯入預檢拒絕不合法的 %s', async (field, value, code, suffix, reported) => {
  const source = schoolworkSource()
  const [task] = source.data.logs[0].tasks
  if (value === undefined) delete task[field]
  else task[field] = value
  const converted = convertForImport(source)
  expect(converted.errors).toEqual([])
  const client = { query: vi.fn() }
  expect(await importConvertedClass(client, converted, importOptions)).toMatchObject({
    status: 'rejected', counts: {}, errors: [{ code, path: '/data/logs/0/tasks/0' + suffix, value: reported }],
  })
  expect(client.query).not.toHaveBeenCalled()
})

it.each([
  ['INVALID_TASK_DATE', source => { source.data.logs[0].tasks[0].createdAt = '2026-02-30' }],
  ['UNKNOWN_STATUS', source => {
    source.data.logs[0].status[schoolworkMarkers.student][schoolworkMarkers.task] = '【虛構未知狀態】'
  }],
])('轉換器以 %s 拒絕來源，匯入不開交易', async (code, change) => {
  const source = schoolworkSource()
  change(source)
  const converted = convertForImport(source)
  expect(converted.errors).toContainEqual(expect.objectContaining({ code }))
  const client = { query: vi.fn() }
  expect(await importConvertedClass(client, converted, importOptions)).toMatchObject({
    status: 'rejected', counts: {}, errors: [{ code: 'NOT_READY_FOR_IMPORT' }],
  })
  expect(client.query).not.toHaveBeenCalled()
})

it('預檢攔下不一致學期、重複主鍵與失效參照', () => {
  const converted = convertForImport(schoolworkSource())
  expect(converted.errors).toEqual([])
  const [task] = converted.rows.tasks
  const [submission] = converted.rows.submissions
  task.semester = '114-2'
  converted.rows.tasks.push({ ...task, source_path: '/data/logs/0/tasks/2', semester: '115-1' })
  converted.rows.submissions.push({ ...submission }, { ...submission, task_id: null, student_id: null })
  expect(planImport(converted, importOptions).errors).toEqual([
    { code: 'INVALID_TASK_SEMESTER', path: task.source_path, value: '114-2' },
    { code: 'DUPLICATE_TASK_KEY', path: '/data/logs/0/tasks/2', value: task.id },
    { code: 'DUPLICATE_SUBMISSION_KEY', path: submission.source_path, value: [submission.task_id, submission.student_id] },
    { code: 'INVALID_SUBMISSION_TASK', path: submission.source_path, value: null },
    { code: 'INVALID_SUBMISSION_STUDENT', path: submission.source_path, value: null },
  ])
})
