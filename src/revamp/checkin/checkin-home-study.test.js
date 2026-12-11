import { expect, test } from 'vitest'
import { checkinModel, newDraft, planCheckin } from './checkin-model.js'

const taskId = 'synthetic-task'
const date = '2026-12-11'
const student = (seat, enrollment_status) => ({
  entity: 'student', key: { student_id: String(seat) },
  value: { name: '測試' + String(seat).padStart(2, '0'), seat_number: seat, enrollment_status },
})
const submission = (seat, status) => ({
  entity: 'submission', key: { task_id: taskId, student_id: String(seat) },
  rev: 1, value: { status, assignment_active: true },
})

test('標記在家自學，只有有效的待收列計入自動準時', () => {
  const rows = [
    { entity: 'task', key: { task_id: taskId }, value: { title: '合成作業', due_on: date } },
    student(1, 'home_study'), student(2, 'home_study'), student(3, 'enrolled'), student(4, 'enrolled'),
    submission(2, 'pending'), submission(3, 'exempt'), submission(4, 'pending'),
  ]
  const model = checkinModel(rows, taskId, date)
  expect(model.people.map(({ seat, homeStudy, status, version }) => [seat, homeStudy, status, version])).toEqual([
    [1, true, 'unavailable', '[[0,null],"unavailable",null,null,"home_study",null]'],
    [2, true, 'pending', '[[1,null],"pending",null,null,"home_study",null]'],
    [3, false, 'exempt', '[[1,null],"exempt",null,null,"enrolled",null]'],
    [4, false, 'pending', '[[1,null],"pending",null,null,"enrolled",null]'],
  ])
  const plan = planCheckin(model, newDraft(model))
  expect(plan.automatic).toBe(2)
  expect(plan.items).toEqual(['2', '4'].map(student_id => ({
    type: 'submission.set_status', input: { task_id: taskId, student_id, status: 'on_time', only_if_no_proposal: true },
    expect: { rev: 1 },
  })))
})
