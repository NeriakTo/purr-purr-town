import { expect, it } from 'vitest'
import { editFields, editPlan } from './passport-model.js'

const own = { name: '測試01', seat_number: 1, enrollment_status: 'enrolled', avatar: '🐱' }
const base = editFields(own)
const row = (student_id, avatar, enrollment_status) => ({
  key: { student_id }, value: { avatar, enrollment_status },
})
const plan = (avatar, students = [], latest = base) => editPlan('own', base, { ...base, avatar }, latest, students)

it('頭像單欄最小 payload，舊格式原值與無圖不送，非法鍵不入列', () => {
  expect(plan('v2:cat')).toEqual({ kind: 'ready', items: [
    { type: 'student.update_profile', input: { student_id: 'own', avatar: 'v2:cat' } },
  ] })
  expect(plan(base.avatar)).toEqual({ kind: 'ready', items: [] })
  expect(plan('v2:unknown').kind).toBe('invalid_input')
})

it('同欄過期與在校、自學占用不可覆蓋，轉出、封存、無效值可略過', () => {
  expect(plan('v2:cat', [], { ...base, avatar: 'v2:dog' }).kind).toBe('changed')
  for (const status of ['enrolled', 'home_study']) {
    expect(plan('v2:cat', [row('other', 'v2:cat', status)]).kind).toBe('avatar_taken')
  }
  expect(plan('v2:cat', [
    row('own', 'v2:cat', 'enrolled'), row('retired', 'v2:cat', 'transferred'),
    row('stored', 'v2:cat', 'archived'), row('old', 'cat', 'enrolled'), row('empty', null, 'home_study'),
  ]).kind).toBe('ready')
})
