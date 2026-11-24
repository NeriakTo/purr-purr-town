import { expect, it } from 'vitest'
import { planImport } from './import/plan.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'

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
