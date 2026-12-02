import { expect, it } from 'vitest'
import { buildTodayTasks } from '../today/today-model.js'
import { buildTaskOverview, filterTasks } from './task-overview-model.js'
import { taskWorkbook } from './task-overview-export.js'

const date = '2026-11-30'
const task = (id, { voided = false, due_on = date, task_type = '作業' } = {}) => ({
  entity: 'task', key: { task_id: id }, rev: 1,
  value: { title: id, due_on, published_on: date, task_type, voided },
})
const student = (seat, enrollment_status = 'enrolled') => ({
  entity: 'student', key: { student_id: String(seat) }, rev: 1,
  value: { enrollment_status, seat_number: seat, name: '測試' + String(seat).padStart(2, '0') },
})
const submission = (id, person, status, fields = {}) => ({
  entity: 'submission', key: { task_id: id, student_id: String(person) }, rev: 1,
  value: { status, assignment_active: true, ...fields },
})
const correction = (id, student_id, status, round) => ({
  entity: 'correction', key: { correction_id: id }, rev: 1,
  value: { task_id: '測試作業', student_id, status, round },
})
const rows = [
  student(6, 'home_study'), student(5, 'transferred'), student(4), student(3), student(2), student(1),
  task('測試作業'), task('測試作廢', { voided: true }), task('測試考試', { due_on: '2026-12-01', task_type: '考試' }),
  submission('測試作業', 1, 'makeup'), submission('測試作業', 2, 'leave'),
  submission('測試作業', 3, 'pending', { assignment_active: false }),
  { entity: 'submission_proposal', key: { task_id: '測試作業', student_id: '4' },
    value: { proposed_status: 'missing' } },
  correction('舊輪', '4', 'confirmed', 1),
  correction('新輪', '4', 'required', 2),
]

it('作業與已作廢分開，完成分母沿今日模型，類型取有效任務', () => {
  const overview = buildTaskOverview({ confirmed: rows, rows })
  expect(overview.active.map(card => card.id)).toEqual(['測試作業', '測試考試'])
  expect(overview.voided.map(card => card.id)).toEqual(['測試作廢'])
  expect(filterTasks(overview, '考試').map(card => card.id)).toEqual(['測試考試'])
  const expected = buildTodayTasks({ rows, date }).cards[0]
  expect(overview.active[0]).toMatchObject({ done: expected.done, total: expected.total, remaining: 1 })
  expect(overview.active[0].people.map(({ seat, status }) => [seat, status]))
    .toEqual([[1, 'makeup'], [2, 'leave'], [4, 'pending']])
  expect(overview.active[0]).not.toHaveProperty('proposalCount')
})

it('學生只列未完成及現行訂正，歷史訂正保留輪次與終態', () => {
  const overview = buildTaskOverview({ confirmed: rows, rows })
  expect(overview.students.map(({ seat }) => seat)).toEqual([1, 2, 3, 4])
  expect(overview.students[3].tasks.map(({ id }) => id)).toEqual(['測試作業', '測試考試'])
  expect(overview.students[3].corrections.map(({ id }) => id)).toEqual(['新輪'])
  expect(overview.ended[0]).toMatchObject({ id: '舊輪', round: 1, status: 'confirmed', title: '測試作業' })
})

it('復原退回後已取消的新輪留在歷史，恢復的待看輪回到進行中', () => {
  const restored = [...rows.slice(0, -2), correction('舊輪', '4', 'returned', 1),
    correction('新輪', '4', 'cancelled', 2)]
  const overview = buildTaskOverview({ confirmed: restored, rows: restored })
  expect(overview.ongoing.map(round => round.id)).toEqual(['舊輪'])
  expect(overview.ended.map(round => round.id)).toEqual(['新輪'])
  expect(overview.students.find(person => person.seat === 4).corrections.map(round => round.id)).toEqual(['舊輪'])
})

it('Excel 只讀確認列，按座號排序，保留不參與與最新確認訂正', () => {
  const workbook = taskWorkbook(rows, '測試作業', '測試班')
  expect(workbook.filename).toContain('測試班')
  expect(workbook.filename).toContain(date)
  expect(workbook.rows).toEqual([
    [1, '測試01', '補交', ''],
    [2, '測試02', '請假', ''],
    [3, '測試03', '沒有這份作業', ''],
    [4, '測試04', '待收', '第 2 輪 要訂正'],
  ])
  expect(taskWorkbook(rows, '只有待送', '測試班')).toBeNull()
})

it('訂正退回及復原前後，Excel 仍取最大確認輪次，待送只出現在進行中', () => {
  const base = rows.slice(0, -2)
  const original = correction('原輪', '4', 'confirmed', 1)
  const newer = correction('次輪', '4', 'required', 2)
  const confirmed = [...base, original]
  const projected = [...base, { ...original, value: { ...original.value, status: 'redo' } },
    { ...newer, pendingOperations: [{ op_id: '待送退回' }] }]
  expect(buildTaskOverview({ confirmed, rows: projected }).ongoing[0]).toMatchObject({ id: '次輪', pending: true })
  const excel = data => taskWorkbook(data, '測試作業', '測試班').rows.at(-1)
  expect(excel(confirmed)).toEqual([4, '測試04', '待收', '第 1 輪 訂正完成'])
  expect(excel(projected)).toEqual([4, '測試04', '待收', '第 2 輪 要訂正'])
  expect(excel([...confirmed, { ...newer, value: { ...newer.value, status: 'cancelled' } }]))
    .toEqual([4, '測試04', '待收', '第 2 輪 已取消這一輪。'])
})

it('舊扣分、真缺列與版本不全彼此獨立', () => {
  const confirmed = rows.map(row => row.entity === 'submission' && row.key.student_id === '2'
    ? { ...row, incomplete: true } : row)
  const overview = buildTaskOverview({ confirmed, rows: confirmed, effects: [
    { task_id: '測試作業', student_id: '4', status: 'legacy_unresolved' },
  ] })
  expect(overview.active[0].people).toEqual(expect.arrayContaining([
    expect.objectContaining({ seat: 2, version: null }),
    expect.objectContaining({ seat: 4, version: { rev: 0 }, restricted: true }),
  ]))
})
