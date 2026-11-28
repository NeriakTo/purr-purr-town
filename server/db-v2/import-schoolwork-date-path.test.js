import { expect, it } from 'vitest'
import { mapSchoolwork } from './import/plan-schoolwork.js'
import { convertForImport } from './test-support/import-fixtures.js'
import { schoolworkSource } from './test-support/import-schoolwork-fixtures.js'

it('日誌日期回退時，缺少作業路徑片段就使用完整來源路徑', () => {
  const { rows } = convertForImport(schoolworkSource())
  const [task] = rows.tasks
  task.raw = { ...task.raw, createdAt: undefined }
  task.published_on = 'fixture-invalid-date'
  task.source_path = '/data/logs/0/fixture'
  const errors = []
  mapSchoolwork(rows, errors)
  expect(errors).toEqual([{
    code: 'INVALID_TASK_PUBLISHED_ON', path: '/data/logs/0/fixture/date', value: 'fixture-invalid-date',
  }])
})
