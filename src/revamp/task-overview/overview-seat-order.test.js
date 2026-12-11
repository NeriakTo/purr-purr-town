import { expect, test } from 'vitest'
import { buildTaskOverview } from './task-overview-model.js'

const task = (id, title) => ({
  entity: 'task', key: { task_id: id }, rev: 1,
  value: { title, due_on: '2026-12-11' },
})
const student = (id, seat) => ({
  entity: 'student', key: { student_id: id },
  value: { enrollment_status: 'enrolled', name: '測試' + id, ...(seat === undefined ? {} : { seat_number: seat }) },
})
const round = (id, studentId, number = 1, taskId = 'task') => ({
  entity: 'correction', key: { correction_id: id }, rev: 1,
  value: { task_id: taskId, student_id: studentId, status: 'confirmed', round: number },
})

test('總覽已結束先比作業再比輪次，同一輪空座號依學生編號排在最後', () => {
  const confirmed = [task('task', '合成作業 A'), task('other', '合成作業 B'),
    student('03', 3), student('01', 1), student('08', null), student('07')]
  const rounds = [round('03', '03'), round('08', '08'), round('07', '07'), round('01', '01'),
    round('08-next', '08', 2), round('other-next', '01', 3, 'other')]
  for (const shuffled of [rounds, rounds.toReversed(), [...rounds.slice(2), ...rounds.slice(0, 2)]]) {
    const overview = buildTaskOverview({ confirmed, rows: [...confirmed, ...shuffled] })
    expect(overview.ended.map(entry => entry.id)).toEqual(['08-next', '01', '03', '07', '08', 'other-next'])
  }
})
