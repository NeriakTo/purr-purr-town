import { expect, test } from 'vitest'
import { recordCorrectionSeats } from './record-correction-seats.js'

const taskId = 'synthetic-task'
const task = { entity: 'task', key: { task_id: taskId }, value: { voided: true } }
const student = (number, enrollment_status = 'enrolled') => ({
  entity: 'student', key: { student_id: String(number) },
  value: { seat_number: number, name: '測試0' + number, enrollment_status },
})
const submission = (number, status, assignment_active = true) => ({
  entity: 'submission', key: { task_id: taskId, student_id: String(number) }, value: { status, assignment_active },
})
const rows = [
  student(1), student(2), student(3), student(4, 'home_study'), student(5), student(6), student(7),
  submission(2, 'exempt'), submission(3, 'leave'), submission(6, 'pending', false), submission(7, 'on_time'),
  { entity: 'correction', value: { task_id: taskId, student_id: '5', status: 'required' } },
]

test.each([
  ['已作廢', [task, ...rows]],
  ['缺少作業列', rows],
])('%s時全班不可選、沒有未交，並保留其他狀態', (_state, input) => {
  const { seats, preselected } = recordCorrectionSeats(input, taskId, true)
  expect(seats.map(({ seat, eligible, unsubmitted, label }) => [seat, eligible, unsubmitted, label])).toEqual([
    [1, false, false, ''], [2, false, false, '免交'], [3, false, false, '請假'],
    [4, false, false, '在家自學'], [5, false, false, '訂正中'],
    [6, false, false, '沒指派'], [7, false, false, ''],
  ])
  expect([...preselected]).toEqual([])
})
