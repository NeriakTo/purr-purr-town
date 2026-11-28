import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { IMPORTER_VERSION, planImport } from './import/plan.js'
import { writeImport } from './import/write.js'
import { classSnapshot } from './test-support/checks.js'
import { updateStudentProfile } from './test-support/class-student-group.js'
import { submit } from './test-support/operations.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { convertForImport, importOptions, importSource, importStudent } from './test-support/import-fixtures.js'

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
      counts: { classes: 1, class_ownership: 1, migration_batches: 1, students: 0, accounts: 0, transactions: 0, groups: 0, announcements: 0, seating: 1, comments: 0, tasks: 0, submissions: 0, effects: 0, rules: 6, rule_versions: 6, settings_entries: 5, products: 6, inventory_items: 0, jobs: 3, daily_duties: 0 },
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

  it('寫入學生、座號、兩種免交規則及每人的零點數帳戶', async () => {
    const source = importSource([
      importStudent('05', {
        avatar: '🐈',
        group: 'unassigned',
        taskExemptRules: [{ keyword: '練習', taskType: '作業' }],
      }),
      importStudent(' 7 ', {
        avatar: null,
        group: '第一組',
        inactive: true,
        taskExemptRules: { keywords: ['甲', '乙'], taskTypes: ['作業', '考試'] },
      }),
      importStudent(null, { seatNumber: 8 }),
    ])
    const converted = convertForImport(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({
      status: 'imported',
      counts: { students: 3, accounts: 3 },
      notices: [
        { code: 'LEGACY_EXEMPT_RULES_EXPANDED', path: '/data/students/1/taskExemptRules', value: 4 },
        { code: 'MISSING_SEAT_NUMBER', path: '/data/students/2/number', value: null },
      ],
    })
    const { rows: students } = await owner.query(`
      SELECT *, avatar IS NULL AS avatar_is_null
      FROM ppt.students WHERE class_id = $1 ORDER BY seat_number NULLS LAST
    `, [result.class_id])
    const common = { class_id: result.class_id, name: '【虛構學生】', rev: 1, last_op_id: null }
    expect(students).toEqual([
      {
        ...common, student_id: converted.rows.students[0].id, seat_number: 5, avatar: '🐈',
        avatar_is_null: false, group_key: null, enrollment_status: 'enrolled',
        exempt_rules: [{ keyword: '練習', taskType: '作業' }],
      },
      {
        ...common, student_id: converted.rows.students[1].id, seat_number: 7, avatar: null,
        avatar_is_null: true, group_key: '第一組', enrollment_status: 'home_study',
        exempt_rules: [
          { keyword: '甲', taskType: '作業' }, { keyword: '甲', taskType: '考試' },
          { keyword: '乙', taskType: '作業' }, { keyword: '乙', taskType: '考試' },
        ],
      },
      {
        ...common, student_id: converted.rows.students[2].id, seat_number: null, avatar: null,
        avatar_is_null: true, group_key: null, enrollment_status: 'enrolled', exempt_rules: [],
      },
    ])
    const { rows: accounts } = await owner.query('SELECT * FROM ppt.accounts WHERE class_id = $1', [result.class_id])
    expect(accounts).toHaveLength(3)
    expect(accounts).toEqual(expect.arrayContaining(students.map((student) => ({
      class_id: result.class_id, student_id: student.student_id,
      balance: '0', total_earned: '0', rev: 1, last_op_id: null,
    }))))
    const { rows: batches } = await owner.query(
      'SELECT import_notices FROM ppt.migration_batches WHERE class_id = $1', [result.class_id],
    )
    expect(batches).toEqual([{ import_notices: result.notices }])
  })

  it.each([
    ['avatar', 42, 'INVALID_AVATAR'],
    ['avatar', '頭'.repeat(201), 'INVALID_AVATAR'],
    ['name', '', 'INVALID_STUDENT_NAME'],
    ['number', '5A', 'INVALID_SEAT_NUMBER'],
    ['number', 5.5, 'INVALID_SEAT_NUMBER'],
    ['number', 0, 'INVALID_SEAT_NUMBER'],
    ['number', 1000, 'INVALID_SEAT_NUMBER'],
  ])('學生欄位 %s 為 %j 時整班拒絕', async (field, value, code) => {
    const converted = convertForImport(importSource([importStudent(1, { [field]: value })]))
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({
      status: 'rejected', errors: [{ code, path: '/data/students/0/' + field, value }], counts: {},
    })
    await expectNoClassRows(owner, converted.rows.classes[0].id)
  })

  it.each([
    ['有交易但餘額與累計皆零', {
      balance: 0, totalEarned: 0,
      transactions: [{ id: 'tx-fixture', amount: 0, date: '2026-11-14', reason: '虛構交易' }],
    }],
    ['有非零餘額', { balance: 1, totalEarned: 0 }],
    ['有非零累計', { balance: 0, totalEarned: 1 }],
  ])('%s 的班級成功匯入', async (_name, bank) => {
    const converted = convertForImport(importSource([importStudent(1), importStudent(2, { bank })]))
    expect(converted.report.ready_for_import).toBe(true)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    const studentId = converted.rows.students[1].id
    const { rows } = await owner.query(`
      SELECT to_jsonb(a.balance) AS balance, to_jsonb(a.total_earned) AS total_earned,
        (SELECT count(*)::int FROM ppt.transactions t WHERE t.class_id = a.class_id AND t.student_id = a.student_id) AS transactions
      FROM ppt.accounts a WHERE class_id = $1 AND student_id = $2
    `, [result.class_id, studentId])
    expect(rows).toEqual([{ balance: bank.balance, total_earned: bank.totalEarned, transactions: 1 }])
  })

  it.each([
    ['兩位在學同號', 5, 5, false],
    ['在學與在家自學同號', 5, 5, true],
    ['字串前導零正規化後同號', '5', '05', false],
  ])('%s 時拒絕並維持零列', async (_name, first, second, inactive) => {
    const source = importSource([importStudent(first), importStudent(second, { inactive })])
    const converted = convertForImport(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({
      status: 'rejected', counts: {},
      errors: [{
        code: 'DUPLICATE_SEAT_NUMBER',
        path: '/data/students',
        value: { seat_number: 5, student_paths: ['/data/students/0', '/data/students/1'] },
      }],
    })
    await expectNoClassRows(owner, converted.rows.classes[0].id)
  })

  it('略過對照檢查後由 SQL 擋下重複座號並回復整班', async () => {
    const source = importSource([importStudent(1), importStudent(2, { inactive: true })])
    const plan = planImport(convertForImport(source), importOptions)
    plan.students[1].seat_number = 1
    const result = await writeImport(owner, plan)
    expect(result).toMatchObject({
      status: 'rejected', counts: {},
      errors: [{
        code: 'DUPLICATE_SEAT_NUMBER',
        path: '/data/students',
        value: { seat_number: 1, student_paths: ['/data/students/0', '/data/students/1'] },
      }],
    })
    await expectNoClassRows(owner, plan.class_id)
  })

  it.each(['缺帳戶', '餘額不符', '累計不符'])('SQL 發現%s時回復整班', async (fault) => {
    const plan = planImport(convertForImport(importSource([importStudent(1)])), importOptions)
    if (fault === '缺帳戶') plan.accounts.pop()
    if (fault === '餘額不符') plan.accounts[0].balance = 1
    if (fault === '累計不符') plan.accounts[0].total_earned = 1
    const result = await writeImport(owner, plan)
    expect(result).toMatchObject({
      status: 'rejected', counts: {},
      errors: [{ code: 'ACCOUNT_TOTAL_MISMATCH', path: '/data/students/0/bank' }],
    })
    await expectNoClassRows(owner, plan.class_id)
  })

  it('OP-05 以 rev 1 修改已匯入學生時擋下重複座號', async () => {
    const converted = convertForImport(importSource([importStudent(1), importStudent(2)]))
    const { class_id: classId } = await importConvertedClass(owner, converted, importOptions)
    const studentId = converted.rows.students[1].id
    const before = await classSnapshot(owner, classId)
    const receipt = await submit(owner, updateStudentProfile({ classId, studentId }, { seat_number: 1 }, { rev: 1 }))
    expect(receipt).toMatchObject({ status: 'rejected', code: 'INVALID_PAYLOAD' })
    expect(await classSnapshot(owner, classId)).toBe(before)
  })

  it('ppt_web 直接匯入權限不足且整班零列', async () => {
    const web = await connectAsRole(database(), 'ppt_web')
    const converted = convertForImport()
    await expect(importConvertedClass(web, converted, importOptions)).rejects.toMatchObject({ code: '42501' })
    await expectNoClassRows(owner, converted.rows.classes[0].id)
  })
})
