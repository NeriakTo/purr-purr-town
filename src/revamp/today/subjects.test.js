import { expect, test } from 'vitest'
import * as today from './today-model.js'

const setting = value => ({ entity: 'setting', key: { key: 'subjects' }, value: { value } })
const student = (seat, status, subjects) => ({
  entity: 'student', key: { student_id: 'synthetic-' + seat },
  value: { seat_number: seat, name: '測試' + String(seat).padStart(2, '0'), enrollment_status: status, exempt_subjects: subjects },
})

test('科目清單保留設定順序並去除重複與空白，空清單使用預設五科', () => {
  for (const rows of [[], [setting([])], [setting([' ', '', null])]]) {
    expect(today.subjectsOf(rows)).toEqual(['國語', '數學', '英語', '社會', '自然'])
  }
  expect(today.subjectsOf([setting(['合成科目', '數學', '合成科目', ''])])).toEqual(['合成科目', '數學'])
  expect(Object.isFrozen(today.DEFAULT_SUBJECTS)).toBe(true)
})

test('不用交名單依座號並優先列在家自學，發布名冊保持原有欄位', () => {
  const rows = [
    student(21, 'home_study', ['國語']), student(19, 'archived', ['國語']),
    student(15, 'enrolled', ['國語', '數學']), student(23, 'enrolled'),
    student(7, 'enrolled', ['國語']), student(12, 'transferred', ['國語']),
  ]
  const { form } = today.buildTodayTasks({ rows, date: '2026-12-11' })
  expect(form.assigneeCount).toBe(3)
  expect(form.roster).toEqual([7, 15, 23].map(seat => ({ id: 'synthetic-' + seat, seat, name: '測試' + String(seat).padStart(2, '0') })))
  expect(today.exemptStudentsOf(form.exemptionRoster, '國語')).toEqual([
    { id: 'synthetic-7', seat: 7, name: '測試07', reason: '國語' },
    { id: 'synthetic-15', seat: 15, name: '測試15', reason: '國語' },
    { id: 'synthetic-21', seat: 21, name: '測試21', reason: '在家自學' },
  ])
  expect(today.exemptStudentsOf(form.exemptionRoster, null)).toEqual([
    { id: 'synthetic-21', seat: 21, name: '測試21', reason: '在家自學' },
  ])
})
