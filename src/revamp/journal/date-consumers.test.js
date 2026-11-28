import { expect, it } from 'vitest'
import { buildPlaza } from '../plaza/plaza-model.js'
import { buildTodayTasks } from '../today/today-model.js'

const today = '2026-11-15'
const date = '2026-11-18'
const row = (entity, key, value) => ({ entity, key, value })
const rows = [
  row('student', { student_id: 's1' }, { name: '測試01', seat_number: 1, enrollment_status: 'enrolled' }),
  row('student', { student_id: 's2' }, { name: '測試02', seat_number: 2, enrollment_status: 'enrolled' }),
  row('task', { task_id: 'old' }, { title: '測試作業一', due_on: '2026-11-14' }),
  row('task', { task_id: 'now' }, { title: '測試作業二', due_on: today }),
  row('task', { task_id: 'later' }, { title: '測試作業三', due_on: date }),
  row('submission', { task_id: 'old', student_id: 's2' }, { status: 'on_time', assignment_active: true }),
]

it('看別天的第二行與主體名稱使用截止月日', () => {
  const [card] = buildTodayTasks({ rows, date, today }).cards
  expect(card.detail).toBe('截止 11/18｜待收 2｜完成 0/2')
  expect(card.label).toBe('測試作業三，截止 11/18｜待收 2｜完成 0/2')
})

it('看別天時預設截止日仍是這台裝置的明天', () => {
  expect(buildTodayTasks({ rows, date, today }).form.dueOn).toBe('2026-11-16')
})

it('欠交照這台裝置的今天，完成數照所看日期', () => {
  for (const viewed of [date, '2026-11-10']) {
    expect(buildPlaza({ rows, date: viewed, today }).unassigned.map(card => card.markers.overdue)).toEqual([true, false])
  }
  expect(buildPlaza({ rows, date, today }).unassigned.map(card => card.progress.total)).toEqual([1, 1])
})

it('兩個模型省略裝置日期時沿用原日期與欄位值', () => {
  const tasks = buildTodayTasks({ rows, date })
  expect(tasks).toEqual(buildTodayTasks({ rows, date, today: date }))
  expect(tasks.cards.map(card => card.detail)).toEqual(['截止今天｜待收 2｜完成 0/2'])
  expect(tasks.form.dueOn).toBe('2026-11-19')
  const plaza = buildPlaza({ rows, date })
  expect(plaza).toEqual(buildPlaza({ rows, date, today: date }))
  expect(plaza.unassigned.map(card => card.markers.overdue)).toEqual([true, true])
})
