import { expect, test } from 'vitest'
import { correctionRoster, trackedCorrections } from './correction-model.js'

const task = { entity: 'task', key: { task_id: 'task' }, value: { title: '合成作業' } }
const student = (id, seat) => ({
  entity: 'student', key: { student_id: id },
  value: { enrollment_status: 'enrolled', name: '測試' + id, ...(seat === undefined ? {} : { seat_number: seat }) },
})
const round = (id, studentId, status, number = 1) => ({
  entity: 'correction', key: { correction_id: id }, rev: 1,
  value: { task_id: 'task', student_id: studentId, status, round: number },
})
const students = [student('03', 3), student('01', 1), student('08', null), student('07')]
const order = ['01', '03', '07', '08']
const mixed = rows => [rows, rows.toReversed(), [...rows.slice(2), ...rows.slice(0, 2)]]

test('訂正名冊依座號排序，空座號依學生編號排在最後', () => {
  for (const rows of mixed(students)) {
    expect(correctionRoster(rows).map(person => person.id)).toEqual(order)
  }
})

test('追蹤進行中輪次依座號排序，空座號依學生編號排在最後', () => {
  const rounds = students.map(({ key: { student_id: id } }) => round(id, id, 'required'))
  for (const rows of mixed(rounds)) {
    const [group] = trackedCorrections([task, ...rows], correctionRoster(students))
    expect(group.entries.map(entry => entry.id)).toEqual(order)
  }
})

test('已結束同座號先比輪次，再比學生編號，空座號排在最後', () => {
  const rounds = students.map(({ key: { student_id: id } }) => round(id, id, 'confirmed'))
  rounds.push(round('01-next', '01', 'confirmed', 2), round('08-next', '08', 'confirmed', 2))
  for (const rows of mixed(rounds)) {
    const [group] = trackedCorrections([task, ...rows], correctionRoster(students))
    expect(group.ended.map(entry => entry.id)).toEqual(['01-next', '01', '03', '08-next', '07', '08'])
  }
})
