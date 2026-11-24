import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'

async function expectNoClassRows(client, classId) {
  const { rows: tables } = await client.query(`
    SELECT format('%I.%I', schemaname, tablename) AS qualified
    FROM pg_catalog.pg_tables WHERE schemaname = 'ppt'
  `)
  expect(tables).toContainEqual({ qualified: 'ppt.migration_batches' })
  for (const { qualified } of tables) {
    const { rows } = await client.query(`SELECT 1 FROM ${qualified} WHERE class_id = $1`, [classId])
    expect(rows, qualified).toEqual([])
  }
}

describeDatabase('舊班匯入', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  it('建立班級、擁有者及批次', async () => {
    const converted = convertForImport()
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toEqual({
      status: 'imported',
      class_id: converted.rows.classes[0].id,
      batch_id: converted.rows.migration_batches[0].id,
      errors: [],
      notices: [],
      counts: { classes: 1, class_ownership: 1, migration_batches: 1 },
    })
    const { rows } = await owner.query(
      'SELECT batch_id FROM ppt.migration_batches WHERE class_id = $1', [result.class_id],
    )
    expect(rows).toEqual([{ batch_id: result.batch_id }])
  })

  it.each([
    ['未就緒', 'NOT_READY_FOR_IMPORT', (converted) =>
      convertForImport(converted.rows.migration_sources[0].raw, {})],
    ['轉換器版本不符', 'CONVERTER_VERSION_MISMATCH', (converted) => {
      converted.report.converter_version = '舊版本'
      return converted
    }],
    ['缺少 teacherId', 'INVALID_TEACHER_ID', undefined, { teacherId: undefined }],
    ['classStatus 不合', 'INVALID_CLASS_STATUS', undefined, { classStatus: 'closed' }],
    ['schoolYear 不合', 'INVALID_SCHOOL_YEAR', undefined, { schoolYear: '' }],
    ['alias 不合', 'INVALID_ALIAS', undefined, { alias: '字'.repeat(101) }],
    ['班級列超過一筆', 'INVALID_CLASS_COUNT', (converted) => {
      converted.rows.classes.push(converted.rows.classes[0])
      return converted
    }],
    ['未匯入的表含他班列', 'CLASS_ID_MISMATCH', (converted) => {
      converted.rows.legacy_ids[0].class_id = '另一班'
      return converted
    }],
  ])('%s 時拒絕並維持零列', async (_name, code, change, options) => {
    const converted = convertForImport()
    const classId = converted.rows.classes[0].id
    const result = await importConvertedClass(owner, change ? change(converted) : converted, {
      ...importOptions, ...options,
    })
    expect(result.status).toBe('rejected')
    expect(result.errors).toContainEqual(expect.objectContaining({ code }))
    expect(result.counts).toEqual({})
    await expectNoClassRows(owner, classId)
  })
})
