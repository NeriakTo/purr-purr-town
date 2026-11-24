import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { IMPORTER_VERSION, planImport } from './import/plan.js'
import { writeImport } from './import/write.js'
import { classSnapshot } from './test-support/checks.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { convertForImport, importOptions, importSource } from './test-support/import-fixtures.js'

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

  it.each([
    ['active', {}, null, null],
    ['archived', { schoolYear: '115', alias: '【虛構別名】' }, '115', '【虛構別名】'],
    ['active', { schoolYear: null, alias: '' }, null, ''],
  ])('完整寫入班級與批次欄位（%s、%j）', async (classStatus, extra, schoolYear, alias) => {
    const source = importSource()
    if (classStatus === 'archived') delete source.data.teacher
    source.data.logs.push({
      date: '2026-11-14',
      tasks: [{ id: 'task-fixture', title: '虛構作業', type: '作業' }],
    })
    const converted = convertForImport(source)
    const options = { ...importOptions, ...extra, classStatus }
    const result = await importConvertedClass(owner, converted, options)
    const classId = converted.rows.classes[0].id
    const batch = converted.rows.migration_batches[0]
    expect(result).toMatchObject({ status: 'imported', class_id: classId, notices: converted.report.notices })
    const classes = await owner.query(
      'SELECT *, cutover_date::text FROM ppt.classes WHERE class_id = $1', [classId],
    )
    expect(classes.rows).toEqual([{
      class_id: classId,
      name: source.data.className,
      teacher: source.data.teacher ?? null,
      school_year: schoolYear,
      alias,
      status: classStatus,
      cutover_date: batch.cutover_date,
      rev: 1,
      class_seq: '0',
      last_op_id: null,
    }])
    const ownership = await owner.query('SELECT * FROM ppt.class_ownership WHERE class_id = $1', [classId])
    expect(ownership.rows).toEqual([{ class_id: classId, teacher_id: options.teacherId }])
    const grants = await owner.query('SELECT * FROM ppt.class_authorizations WHERE class_id = $1', [classId])
    expect(grants.rows).toEqual([])
    const batches = await owner.query(
      'SELECT *, cutover_date::text FROM ppt.migration_batches WHERE class_id = $1', [classId],
    )
    expect(batches.rows).toEqual([{
      class_id: classId,
      batch_id: batch.id,
      converter_version: batch.converter_version,
      importer_version: IMPORTER_VERSION,
      source_hash: batch.source_hash,
      decisions: batch.decisions,
      cutover_date: batch.cutover_date,
      validation_errors: batch.validation_errors,
      converter_notices: converted.report.notices,
      import_notices: [],
      import_options: options,
      legacy_link_rulings: null,
      source_snapshot: converted.rows.migration_sources[0].raw,
      imported_at: expect.any(Date),
    }])
  })

  it.each([
    ['className', '', 'INVALID_CLASS_NAME'],
    ['teacher', 42, 'INVALID_CLASS_TEACHER'],
  ])('班級來源 %s 為 %j 時整班拒絕', async (field, value, code) => {
    const source = importSource()
    source.data[field] = value
    const converted = convertForImport(source)
    const classId = converted.rows.classes[0].id
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({ status: 'rejected', errors: [{ code, path: '/data/' + field, value }] })
    await expectNoClassRows(owner, classId)
  })

  it('班名超過 100 字只提示並原樣寫入', async () => {
    const source = importSource()
    source.data.className = '【虛構' + '字'.repeat(100) + '班】'
    const converted = convertForImport(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    const notice = { code: 'CLASS_NAME_TOO_LONG', path: '/data/className', value: source.data.className }
    expect(result).toMatchObject({ status: 'imported', notices: [notice] })
    const { rows } = await owner.query(`
      SELECT c.name, b.import_notices FROM ppt.classes c
      JOIN ppt.migration_batches b USING (class_id) WHERE c.class_id = $1
    `, [result.class_id])
    expect(rows).toEqual([{ name: source.data.className, import_notices: [notice] }])
  })

  it('同批次重跑回已匯入且不改任何一列', async () => {
    const converted = convertForImport()
    const { class_id: classId, batch_id: batchId } = await importConvertedClass(owner, converted, importOptions)
    const before = await classSnapshot(owner, classId)
    const result = await importConvertedClass(owner, converted, { ...importOptions, alias: '【虛構新別名】' })
    expect(result).toMatchObject({ status: 'already_imported', batch_id: batchId, errors: [], counts: {} })
    expect(await classSnapshot(owner, classId)).toBe(before)
  })

  it('來源改一欄後同班異批次遭拒且不改任何一列', async () => {
    const source = importSource()
    const converted = convertForImport(source)
    const { class_id: classId, batch_id: batchId } = await importConvertedClass(owner, converted, importOptions)
    const before = await classSnapshot(owner, classId)
    source.data.teacher = '【虛構另一位老師】'
    const result = await importConvertedClass(owner, convertForImport(source), importOptions)
    expect(result).toMatchObject({
      status: 'rejected', class_id: classId, errors: [{ code: 'CLASS_ALREADY_EXISTS' }], counts: {},
    })
    expect(result.batch_id).not.toBe(batchId)
    expect(await classSnapshot(owner, classId)).toBe(before)
  })

  it('寫入中途批次日期不合法時回復班級與擁有者', async () => {
    const plan = planImport(convertForImport(), importOptions)
    plan.batch.cutover_date = '不是日期'
    await expect(writeImport(owner, plan)).rejects.toMatchObject({ code: '22007' })
    await expectNoClassRows(owner, plan.class_id)
  })
})
