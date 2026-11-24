import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { announcementRow, seatingRow } from './test-support/announcement-seating.js'
import { groupRow } from './test-support/class-student-group.js'
import { classroomSource, expectNoClassRows, seatingSource } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importOptions, importStudent } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班教室資料匯入', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  function importSource(source) {
    return importConvertedClass(owner, convertForImport(source), importOptions)
  }

  async function expectStoredNotice(result, code, path) {
    expect(result.status).toBe('imported')
    const notice = result.notices.find(item => item.code === code && item.path === path)
    expect(notice).toBeDefined()
    const { rows: [batch] } = await owner.query(
      'SELECT import_notices FROM ppt.migration_batches WHERE class_id = $1', [result.class_id],
    )
    expect(batch.import_notices).toContainEqual(notice)
  }

  async function expectRejected(source, code) {
    const result = await importSource(source)
    expect(result).toMatchObject({ status: 'rejected', errors: [{ code }], counts: {} })
    await expectNoClassRows(owner, result.class_id)
  }

  it('寫入別名小組及公告，略過未分組和沒有別名的小組', async () => {
    const source = classroomSource()
    source.data.students.push(importStudent(2, { group: '測試02' }))
    source.data.settings.groupAliases.unassigned = '【虛構未分組】'
    const converted = convertForImport(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    const classId = result.class_id
    expect(result.counts).toMatchObject({ groups: 1, announcements: 1 })
    expect(await groupRow(owner, classId, '測試01')).toEqual({
      class_id: classId, group_key: '測試01', name: '【虛構小組】',
      leader_student_id: null, rev: 1, last_op_id: null,
    })
    expect(await groupRow(owner, classId, '測試02')).toBeUndefined()
    expect(await groupRow(owner, classId, 'unassigned')).toBeUndefined()
    await expectStoredNotice(result, 'GROUP_UNASSIGNED_SKIPPED', '/data/settings/groupAliases/unassigned')
    const id = converted.rows.announcements[0].id
    expect(id).toHaveLength(64)
    expect(await announcementRow(owner, classId, id)).toEqual({
      class_id: classId, announcement_id: id, text: '【虛構公告】',
      color: '測試01', rotation: '15.5', removed: false, rev: 1, last_op_id: null,
    })
    const { rows: [batch] } = await owner.query(
      'SELECT importer_version FROM ppt.migration_batches WHERE class_id = $1', [classId],
    )
    expect(batch.importer_version).toBe('v2-import-r2')
  })

  it.each([
    ['空字串', ''], ['空白', '  '], ['空值', null], ['數字', 9],
  ])('小組別名為%s時用預設名稱並保存提示', async (_label, alias) => {
    const source = classroomSource()
    source.data.settings.groupAliases.測試01 = alias
    const result = await importSource(source)
    await expectStoredNotice(result, 'GROUP_NAME_DEFAULTED', '/data/settings/groupAliases/測試01')
    expect(await groupRow(owner, result.class_id, '測試01')).toMatchObject({ name: '測試01 小隊' })
  })

  it('小組鍵與名稱超長仍照寫並保存提示', async () => {
    const source = classroomSource()
    const key = '組'.repeat(51)
    const name = '【虛構' + '組'.repeat(97) + '】'
    source.data.settings.groupAliases = { [key]: name }
    const result = await importSource(source)
    const path = '/data/settings/groupAliases/' + key
    await expectStoredNotice(result, 'GROUP_KEY_TOO_LONG', path)
    await expectStoredNotice(result, 'GROUP_NAME_TOO_LONG', path)
    expect(await groupRow(owner, result.class_id, key)).toMatchObject({ name })
  })

  it.each([
    ['缺少文字', 'text', undefined, 'INVALID_ANNOUNCEMENT_TEXT'],
    ['數字文字', 'text', 1, 'INVALID_ANNOUNCEMENT_TEXT'],
    ['數字顏色', 'color', 1, 'INVALID_ANNOUNCEMENT_COLOR'],
    ['字串角度', 'rotate', '1', 'INVALID_ANNOUNCEMENT_ROTATION'],
  ])('公告%s時整班零列', async (_label, field, value, code) => {
    const source = classroomSource()
    const [announcement] = source.data.settings.announcements
    if (value === undefined) delete announcement[field]
    else announcement[field] = value
    await expectRejected(source, code)
  })

  it.each([
    ['空文字', 'text', '', 'ANNOUNCEMENT_TEXT_EMPTY', 'text', ''],
    ['超長文字', 'text', '【虛構' + '文'.repeat(497) + '】', 'ANNOUNCEMENT_TEXT_TOO_LONG', 'text'],
    ['超長顏色', 'color', '色'.repeat(31), 'ANNOUNCEMENT_COLOR_TOO_LONG', 'color'],
    ['越界角度', 'rotate', 361, 'ANNOUNCEMENT_ROTATION_OUT_OF_RANGE', 'rotation', '361'],
  ])('公告%s仍照寫並保存提示', async (_label, field, value, code, column, stored = value) => {
    const source = classroomSource()
    source.data.settings.announcements[0][field] = value
    const converted = convertForImport(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    await expectStoredNotice(result, code, '/data/settings/announcements/0/' + field)
    expect(await announcementRow(owner, result.class_id, converted.rows.announcements[0].id))
      .toMatchObject({ [column]: stored })
  })

  it('寫入來源座位六欄、學生新編號及初始版本', async () => {
    const converted = convertForImport(seatingSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { seating: 1 } })
    expect(await seatingRow(owner, result.class_id)).toEqual({
      class_id: result.class_id, rows: 5, cols: 7, view: 'student',
      seats: { '0-0': converted.rows.students[0].id }, objects: { '1-1': '測試01' },
      custom_objects: [{ id: '測試01', label: '【虛構物件】' }], rev: 1, last_op_id: null,
    })
  })

  it('缺座位表時寫入建班預設列且沒有提示', async () => {
    const result = await importSource(classroomSource())
    expect(result).toMatchObject({ status: 'imported', counts: { seating: 1 }, notices: [] })
    expect(await seatingRow(owner, result.class_id)).toEqual({
      class_id: result.class_id, rows: 6, cols: 8, view: 'teacher',
      seats: {}, objects: {}, custom_objects: [], rev: 1, last_op_id: null,
    })
  })

  it('省略座位視角、物件與自訂物件時寫入各欄預設值', async () => {
    const source = seatingSource()
    const chart = source.data.settings.seatingChart
    delete chart.perspective
    delete chart.objects
    delete chart.customObjects
    const result = await importSource(source)
    expect(result.status).toBe('imported')
    expect(await seatingRow(owner, result.class_id)).toMatchObject({
      rows: 5, cols: 7, view: 'teacher', objects: {}, custom_objects: [],
    })
  })

  it.each([
    ['列為零', 'rows', 0, 'INVALID_SEATING_ROWS'],
    ['欄超界', 'cols', 51, 'INVALID_SEATING_COLS'],
    ['列為小數', 'rows', 1.5, 'INVALID_SEATING_ROWS'],
    ['列為字串', 'rows', '6', 'INVALID_SEATING_ROWS'],
    ['缺少列數', 'rows', undefined, 'INVALID_SEATING_ROWS'],
    ['視角空字串', 'perspective', '', 'INVALID_SEATING_VIEW'],
    ['視角超長', 'perspective', '字'.repeat(21), 'INVALID_SEATING_VIEW'],
    ['物件為陣列', 'objects', [], 'INVALID_SEATING_OBJECTS'],
  ])('座位%s時整班零列', async (_label, field, value, code) => {
    const source = seatingSource()
    const chart = source.data.settings.seatingChart
    if (value === undefined) delete chart[field]
    else chart[field] = value
    await expectRejected(source, code)
  })

  it('同一位學生占兩格時整班零列', async () => {
    const source = seatingSource()
    source.data.settings.seatingChart.grid['0-1'] = source.data.students[0].id
    await expectRejected(source, 'DUPLICATE_SEATED_STUDENT')
  })
})
