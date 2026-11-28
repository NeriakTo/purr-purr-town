import { expect, it } from 'vitest'
import { planImport } from './import/plan.js'
import { effectSource, expectedEffect } from './test-support/import-effect-fixtures.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'

it('逐列對照候選與無候選的未裁決歷史效果', () => {
  const converted = convertForImport(effectSource())
  const { legacy_effects: [candidate, unresolved], transactions } = converted.rows
  expect(candidate.link_state).toBe('candidate')
  expect(unresolved.link_state).toBe('unresolved')
  const planned = planImport(converted, importOptions)
  expect(planned.errors).toEqual([])
  expect(planned.effects).toEqual([
    expectedEffect(candidate, transactions.find(row => row.reason === '作業遲交').id),
    expectedEffect(unresolved, null),
  ])
})

it.each(['submission_id', 'student_id', 'task_id'])('歷史效果的 %s 必須與本班繳交相符', field => {
  const converted = convertForImport(effectSource())
  converted.rows.legacy_effects[0][field] = 'fixture-mismatch'
  expect(planImport(converted, importOptions).errors.map(({ code }) => code)).toContain('INVALID_EFFECT_SUBMISSION')
})

it('歷史效果的接替鏈編號不得重複', () => {
  const converted = convertForImport(effectSource())
  const [first, second] = converted.rows.legacy_effects
  second.id = first.id
  expect(planImport(converted, importOptions).errors.map(({ code }) => code)).toContain('DUPLICATE_EFFECT_LINEAGE')
})

it('每筆繳交至多一列歷史效果', () => {
  const converted = convertForImport(effectSource())
  const [first, second] = converted.rows.legacy_effects
  Object.assign(second, { submission_id: first.submission_id, student_id: first.student_id })
  expect(planImport(converted, importOptions).errors.map(({ code }) => code)).toContain('DUPLICATE_EFFECT_SUBMISSION')
})

it('效果編號使用 64 字元的小寫十六進位', () => {
  const converted = convertForImport(effectSource())
  converted.rows.legacy_effects[0].id = 'fixture-invalid-id'
  expect(planImport(converted, importOptions).errors.map(({ code }) => code)).toContain('INVALID_EFFECT_ID')
})
