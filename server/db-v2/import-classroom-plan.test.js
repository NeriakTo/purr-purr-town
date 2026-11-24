import { expect, it } from 'vitest'
import { planImport } from './import/plan.js'
import { classroomSource, commentSource, seatingSource } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'

it('純對照保留別名的前後空白與公告缺值', () => {
  const source = classroomSource()
  source.data.settings.groupAliases.測試01 = ' 【虛構小組】 '
  source.data.settings.announcements = [{ text: '【虛構公告】', color: null, rotate: null }]
  const converted = convertForImport(source)
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.groups).toEqual([{
    class_id: plan.class_id, group_key: '測試01', name: ' 【虛構小組】 ',
    leader_student_id: null, rev: 1, last_op_id: null,
  }])
  expect(plan.announcements).toEqual([{
    class_id: plan.class_id, announcement_id: converted.rows.announcements[0].id,
    text: '【虛構公告】', color: null, rotation: null, removed: false, rev: 1, last_op_id: null,
  }])
})

it('純對照將座位舊編號換成學生新編號，並補座位欄位預設值', () => {
  const source = seatingSource()
  const chart = source.data.settings.seatingChart
  chart.perspective = null
  chart.objects = null
  delete chart.customObjects
  const converted = convertForImport(source)
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.seating).toEqual({
    class_id: plan.class_id, rows: 5, cols: 7, view: 'teacher',
    seats: { '0-0': converted.rows.students[0].id }, objects: {}, custom_objects: [],
    rev: 1, last_op_id: null,
  })
})

it('純對照保留評語鎖定旗標並重設未完成的產生狀態', () => {
  const source = commentSource()
  source.data.students[0].comments['115-1'].status = 'generating'
  const plan = planImport(convertForImport(source), importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.comments).toMatchObject([{
    generation_status: 'idle', generation_error: null, locked_comment: true, locked_motto: false,
  }])
  expect(plan.batch.import_notices).toContainEqual({
    code: 'COMMENT_GENERATION_RESET', path: '/data/students/0/comments/115-1/status', value: 'generating',
  })
})
