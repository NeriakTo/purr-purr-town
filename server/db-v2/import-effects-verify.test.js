import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass, verifyImportedClass } from './import/index.js'
import { effectSource } from './test-support/import-effect-fixtures.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { addImportedEffect } from './test-support/legacy-effects.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班歷史效果核對', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importEffects() {
    const converted = convertForImport(effectSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    const { id: effectId, student_id: studentId, task_id: taskId } = converted.rows.legacy_effects[0]
    return { converted, classId: result.class_id, counts: result.counts, effectId, studentId, taskId }
  }

  it('核對只計同班的效果，候選與無候選欄位都一致', async () => {
    const { converted, counts } = await importEffects()
    await importEffects()
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: true, checked: { ...counts, effects: 2 }, mismatches: [],
    })
  })

  it('移掉建議交易時回報 different 與完整主鍵', async () => {
    const { converted, classId, counts, effectId } = await importEffects()
    await owner.query('UPDATE ppt.effects SET suggested_transaction_id = NULL WHERE class_id = $1 AND effect_id = $2', [
      classId, effectId,
    ])
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: counts,
      mismatches: [{
        table: 'effects', key: { class_id: classId, effect_id: effectId },
        field: 'suggested_transaction_id', kind: 'different',
      }],
    })
  })

  it('少一列效果時回報 missing 與完整主鍵', async () => {
    const { converted, classId, counts, effectId } = await importEffects()
    await owner.query('DELETE FROM ppt.effects WHERE class_id = $1 AND effect_id = $2', [classId, effectId])
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: { ...counts, effects: 1 },
      mismatches: [{ table: 'effects', key: { class_id: classId, effect_id: effectId }, field: null, kind: 'missing' }],
    })
  })

  it('多一列效果時回報 extra 與完整主鍵', async () => {
    const { converted, classId, counts, studentId, taskId } = await importEffects()
    const extraId = await addImportedEffect(owner, { classId, studentId, taskId })
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: counts,
      mismatches: [{ table: 'effects', key: { class_id: classId, effect_id: extraId }, field: null, kind: 'extra' }],
    })
  })
})
