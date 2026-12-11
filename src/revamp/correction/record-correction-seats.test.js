import { expect, test } from 'vitest'
import { recordCorrectionSeats } from './record-correction-seats.js'

const taskId = 'synthetic-task'
const task = { entity: 'task', key: { task_id: taskId }, value: { title: '合成作業' }, assignmentEvidence: {} }
const person = (seat, enrollment = 'enrolled') => ({
  entity: 'student', key: { student_id: String(seat) },
  value: { seat_number: seat, name: '測試' + String(seat).padStart(2, '0'), enrollment_status: enrollment },
})
const submission = (seat, status, active = true) => ({
  entity: 'submission', key: { task_id: taskId, student_id: String(seat) },
  value: { status, assignment_active: active },
})
const openRound = seat => ({
  entity: 'correction', value: { task_id: taskId, student_id: String(seat), status: 'required' },
})
const describeSeats = ({ seats }) => seats.map(({ seat, eligible, label }) => [seat, eligible, label])

test('依座號逐一核對可選、預選與狀態字', () => {
  const students = [
    ...Array.from({ length: 9 }, (_, index) => person(index + 1)),
    person(10, 'home_study'), person(11, 'home_study'), person(12), person(13), person(14),
    person(15, 'transferred'), person(16, 'archived'),
  ]
  const rows = [task, ...students.reverse(),
    submission(1, 'pending'), submission(2, 'missing'), submission(3, 'on_time'),
    submission(4, 'late'), submission(5, 'makeup'), submission(7, 'unknown'),
    submission(8, 'exempt'), submission(9, 'leave'), submission(10, 'on_time'),
    submission(12, 'pending'), openRound(12), submission(13, 'pending', false),
    submission(14, undefined), submission(15, 'pending'), submission(16, 'on_time'),
  ]
  const data = recordCorrectionSeats(rows, taskId, true)
  expect(describeSeats(data)).toEqual([
    [1, true, '未交'], [2, true, '未交'], [3, true, ''], [4, true, ''],
    [5, true, ''], [6, true, '未交'], [7, true, ''], [8, false, '免交'],
    [9, false, '請假'], [10, false, '在家自學'], [11, false, '在家自學'],
    [12, false, '訂正中'], [13, false, '沒指派'], [14, false, ''],
    [15, false, ''], [16, false, ''],
  ])
  expect([...data.preselected]).toEqual(['1', '2', '3', '4', '5', '6', '7'])
})

test('重疊原因依免交、請假、在家自學、訂正中、沒指派的順序顯示', () => {
  const data = recordCorrectionSeats([
    task, person(1, 'home_study'), person(2, 'home_study'), person(3, 'home_study'), person(4),
    submission(1, 'exempt'), submission(2, 'leave'), submission(3, 'pending', false),
    submission(4, 'pending', false), ...[1, 2, 3, 4].map(openRound),
  ], taskId, true)
  expect(describeSeats(data)).toEqual([
    [1, false, '免交'], [2, false, '請假'], [3, false, '在家自學'], [4, false, '訂正中'],
  ])
  expect([...data.preselected]).toEqual([])
})

test('班級不可寫時仍能分辨未交與免交，指派未知時不補記', () => {
  const rows = [{ ...task, assignmentEvidence: null }, person(1), person(2), person(3),
    submission(1, 'pending'), submission(2, 'exempt')]
  const data = recordCorrectionSeats(rows, taskId, false)
  expect(describeSeats(data)).toEqual([[1, false, '未交'], [2, false, '免交'], [3, false, '']])
  expect([...data.preselected]).toEqual([])
  const writable = recordCorrectionSeats(rows, taskId, true)
  expect([...writable.preselected]).toEqual(['1'])
})
