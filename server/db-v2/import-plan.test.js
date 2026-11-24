import { expect, it } from 'vitest'
import { planImport } from './import/plan.js'
import { convertForImport, importOptions, importSource, importStudent } from './test-support/import-fixtures.js'

it('對照是純函式且保留完整來源', () => {
  const converted = convertForImport()
  const original = structuredClone(converted)
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.class_id).toBe(converted.rows.classes[0].id)
  expect(plan.batch_id).toBe(converted.rows.migration_batches[0].id)
  expect(plan.batch.source_snapshot).toEqual(converted.rows.migration_sources[0].raw)
  expect(converted).toEqual(original)
  expect(planImport(converted, importOptions)).toEqual(plan)
})

it('依來源序號對照陣列免交規則且只留下兩個欄位', () => {
  const rules = Array.from({ length: 12 }, (_, index) => ({ keyword: String(index), taskType: '作業' }))
  const converted = convertForImport(importSource([importStudent(1, { taskExemptRules: rules })]))
  converted.rows.exempt_rules.reverse()
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.students[0].exempt_rules).toEqual(rules)
})

it('長姓名、組別與免交規則只提示且原樣對照', () => {
  const name = '【虛構' + '字'.repeat(100) + '學生】'
  const group = '組'.repeat(51)
  const taskExemptRules = Array.from({ length: 51 }, () => ({ keyword: '筆'.repeat(51), taskType: '作業' }))
  const source = importSource([importStudent(1, { name, group, taskExemptRules })])
  const plan = planImport(convertForImport(source), importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.students[0]).toMatchObject({ name, group_key: group, exempt_rules: taskExemptRules })
  expect(plan.notices).toEqual(expect.arrayContaining([
    { code: 'STUDENT_NAME_TOO_LONG', path: '/data/students/0/name', value: name },
    { code: 'GROUP_KEY_TOO_LONG', path: '/data/students/0/group', value: group },
    { code: 'TOO_MANY_EXEMPT_RULES', path: '/data/students/0/taskExemptRules', value: 51 },
    { code: 'EXEMPT_RULE_TEXT_TOO_LONG', path: '/data/students/0/taskExemptRules/0/keyword', value: '筆'.repeat(51) },
  ]))
})

it('舊免交規則的欄位須能組成交叉陣列', () => {
  const source = importSource([importStudent(1, { taskExemptRules: { keywords: '詞', taskTypes: ['作業'] } })])
  const plan = planImport(convertForImport(source), importOptions)
  expect(plan.errors).toContainEqual({
    code: 'INVALID_LEGACY_EXEMPT_RULES',
    path: '/data/students/0/taskExemptRules',
    value: { keywords: '詞', taskTypes: ['作業'] },
  })
})

it('重複座號逐組列出整數及學生來源路徑', () => {
  const source = importSource([
    importStudent('005'), importStudent('5', { inactive: true }), importStudent(5),
    importStudent(2), importStudent('02'), importStudent(null), importStudent(null),
  ])
  const plan = planImport(convertForImport(source), importOptions)
  expect(plan.errors).toEqual([
    {
      code: 'DUPLICATE_SEAT_NUMBER',
      path: '/data/students',
      value: { seat_number: 5, student_paths: ['/data/students/0', '/data/students/1', '/data/students/2'] },
    },
    {
      code: 'DUPLICATE_SEAT_NUMBER',
      path: '/data/students',
      value: { seat_number: 2, student_paths: ['/data/students/3', '/data/students/4'] },
    },
  ])
})
