import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { effectSource, expectedEffect } from './test-support/import-effect-fixtures.js'
import { convertForImport, importOptions, importSource } from './test-support/import-fixtures.js'
import { readEffect, resolveLegacyEffect } from './test-support/legacy-effects.js'
import { submit } from './test-support/operations.js'
import { connectAsRole } from './test-support/roles.js'
import { setStatus, submissionRow } from './test-support/submissions.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

function targetFor(effect) {
  return { classId: effect.class_id, effectId: effect.id, taskId: effect.task_id, studentId: effect.student_id }
}

describeDatabase('舊班歷史效果寫入', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  it('試匯在繳交之後寫入兩種未裁決效果，批次裁決留空', async () => {
    const converted = convertForImport(effectSource())
    const [candidate, unresolved] = converted.rows.legacy_effects
    const client = {
      async query(sql, args) {
        if (sql.includes('INSERT INTO ppt.effects')) {
          expect(await submissionRow(owner, targetFor(candidate))).toMatchObject({ status: 'late' })
        }
        return owner.query(sql, args)
      },
    }
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { effects: 2 } })
    expect(await readEffect(owner, targetFor(candidate))).toEqual(expectedEffect(candidate, candidate.transaction_id))
    expect(await readEffect(owner, targetFor(unresolved))).toEqual(expectedEffect(unresolved, null))
    const { rows } = await owner.query(
      'SELECT legacy_link_rulings FROM ppt.migration_batches WHERE class_id = $1', [result.class_id],
    )
    expect(rows).toEqual([{ legacy_link_rulings: null }])
  })

  it('找不到歷史效果所指繳交時整班拒絕，所有表該班零列', async () => {
    const converted = convertForImport(effectSource())
    converted.rows.legacy_effects[0].submission_id = 'fixture-missing-submission'
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({ status: 'rejected', counts: {}, errors: [{ code: 'INVALID_EFFECT_SUBMISSION' }] })
    await expectNoClassRows(owner, result.class_id)
  })

  it('零效果的班仍可正式匯入，效果實寫零列', async () => {
    const converted = convertForImport(importSource())
    expect(converted.rows.legacy_effects).toEqual([])
    const result = await importConvertedClass(owner, converted, { ...importOptions, mode: 'formal' })
    expect(result).toMatchObject({ status: 'imported', counts: { effects: 0 } })
    const { rows } = await owner.query('SELECT 1 FROM ppt.effects WHERE class_id = $1', [result.class_id])
    expect(rows).toEqual([])
  })

  it.each([
    ['少列', 'DELETE FROM ppt.effects WHERE class_id = $1 AND effect_id = $2'],
    ['狀態不同', "UPDATE ppt.effects SET status = 'dismissed' WHERE class_id = $1 AND effect_id = $2"],
    ['出現有效效果', `UPDATE ppt.effects SET status = 'active', event = 'submission.late',
      root_transaction_id = suggested_transaction_id WHERE class_id = $1 AND effect_id = $2`],
  ])('實寫效果%s時提交前整班退回', async (_label, faultSql) => {
    const converted = convertForImport(effectSource())
    const [candidate] = converted.rows.legacy_effects
    const client = {
      async query(sql, args) {
        const result = await owner.query(sql, args)
        if (sql.includes('INSERT INTO ppt.effects')) {
          await owner.query(faultSql, [candidate.class_id, candidate.id])
        }
        return result
      },
    }
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result).toMatchObject({ status: 'rejected', counts: {}, errors: [{ code: 'WRITTEN_EFFECTS_MISMATCH' }] })
    await expectNoClassRows(owner, result.class_id)
  })

  it.each(['active', 'archived'])('%s 班以相同 OP-14 與 OP-53 處理匯入的未裁決效果', async classStatus => {
    const source = effectSource()
    const [first] = source.data.students
    first.bank = { balance: 0, transactions: [] }
    const converted = convertForImport(source)
    expect(converted.rows.legacy_effects.map(row => row.link_state)).toEqual(['unresolved', 'unresolved'])
    const result = await importConvertedClass(owner, converted, { ...importOptions, classStatus, mode: 'formal' })
    expect(result.status).toBe('imported')
    const [effect] = converted.rows.legacy_effects
    const target = targetFor(effect)
    expect(await readEffect(owner, target)).toEqual(expectedEffect(effect, null))

    const makeup = await submit(owner, setStatus(target, 'makeup', { rev: 1 }))
    if (classStatus === 'archived') {
      expect(makeup).toMatchObject({ status: 'rejected', code: 'CLASS_ARCHIVED' })
      expect(await submit(owner, resolveLegacyEffect(target, 'none'))).toMatchObject({
        status: 'rejected', code: 'CLASS_ARCHIVED',
      })
      expect(await submissionRow(owner, target)).toMatchObject({ status: 'late', rev: 1, basis_rev: 1 })
      expect(await readEffect(owner, target)).toEqual(expectedEffect(effect, null))
      return
    }
    expect(makeup).toMatchObject({ status: 'committed', code: 'OK', result: { transactions: [] } })
    expect(await readEffect(owner, target)).toEqual(expectedEffect(effect, null))
    const resolved = await submit(owner, resolveLegacyEffect(target, 'none', {}, { rev: 2 }))
    expect(resolved).toMatchObject({
      status: 'committed', code: 'OK',
      result: { legacy_effect: { effect_id: target.effectId, status: 'dismissed' } },
    })
    expect(await readEffect(owner, target)).toEqual({ ...expectedEffect(effect, null), status: 'dismissed' })
    expect(await submissionRow(owner, target)).toMatchObject({ status: 'makeup', rev: 3, basis_rev: 3 })
    const { rows } = await owner.query(
      'SELECT legacy_status_at_import FROM ppt.submissions WHERE class_id = $1 AND task_id = $2 AND student_id = $3',
      [target.classId, target.taskId, target.studentId],
    )
    expect(rows).toEqual([{ legacy_status_at_import: 'late' }])
  })
})
