import { expect, test } from 'vitest'
import { recordCorrectionSeats } from './record-correction-seats.js'

const taskId = 'synthetic-task'
const task = { entity: 'task', key: { task_id: taskId }, value: { title: '合成作業' } }
const student = {
  entity: 'student', key: { student_id: 's1' },
  value: { seat_number: 1, name: '測試01', enrollment_status: 'enrolled' },
}
const person = { id: 's1', seat: 1, name: '測試01', status: 'enrolled' }
const openSeat = { ...person, eligible: true, label: '未交', unsubmitted: true }
const unavailableSeat = { ...person, eligible: false, label: '', unsubmitted: false }

test.each([
  { name: '作業可用', rows: [task, student], taskState: 'open', seats: [openSeat], selected: ['s1'] },
  { name: '作業作廢', rows: [{ ...task, value: { voided: true } }, student], taskState: 'voided', seats: [unavailableSeat], selected: [] },
  { name: '已有名冊但缺作業列', rows: [student], taskState: 'missing', seats: [unavailableSeat], selected: [] },
  { name: '沒有任何資料列', rows: [], taskState: 'missing', seats: [], selected: [] },
  { name: '作業列的值為空', rows: [{ ...task, value: null }, student], taskState: 'open', seats: [openSeat], selected: ['s1'] },
])('$name時回報作業狀態並保留格子與預選', ({ rows, taskState, seats, selected }) => {
  const actual = recordCorrectionSeats(rows, taskId, true)
  expect(actual.seats).toEqual(seats)
  expect(actual.preselected).toEqual(new Set(selected))
  expect(actual.taskState).toBe(taskState)
})
