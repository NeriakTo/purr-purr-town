import { expect, test } from 'vitest'
import {
  clearSeats, displayPositions, normalizeSeating, placeItem, removeCustomObject, resizeSeating, seatingPayload,
  waitingStudents,
} from './seating-model.js'

const students = new Map([
  ['s1', { id: 's1', seat: 1, name: '測試01' }],
  ['s2', { id: 's2', seat: 2, name: '測試02' }],
  ['s3', { id: 's3', seat: 3, name: '測試03' }],
])
const custom = { id: 'custom-test', name: '測試物件一', icon: '📚', color: '#dddddd' }

test('預設六行八列，搜尋、清空、縮格和移除自訂物件都保留應保留的資料', () => {
  expect(normalizeSeating()).toEqual({
    rows: 6, cols: 8, view: 'teacher', seats: {}, objects: {}, custom_objects: [],
  })
  const value = normalizeSeating({
    rows: 6, cols: 8, view: 'student', seats: { '0_0': 's1', '5_7': 's3' },
    objects: { '0_1': custom.id, '1_1': custom.id }, custom_objects: [custom],
  })
  expect(waitingStudents(value, students, '測試02')).toEqual([students.get('s2')])
  expect(waitingStudents(value, students, '2')).toEqual([students.get('s2')])
  expect(waitingStudents(resizeSeating(value, 'rows', 1), students, '')).toEqual([students.get('s2'), students.get('s3')])
  expect(removeCustomObject(value, custom.id)).toMatchObject({ objects: {}, custom_objects: [] })
  expect(clearSeats(value)).toEqual({ ...value, seats: {}, objects: {} })
  expect(displayPositions(value)[0]).toBe('5_7')
  expect(displayPositions(value).at(-1)).toBe('0_0')
})

test('只顯示底線座標和名單內學生，讀到的其他鍵與學生往返原樣', () => {
  const value = normalizeSeating({
    rows: 13, cols: 8, seats: { '0_0': 's1', '0-1': 'outside-a', '13_0': 'outside-b', '0_3': 'absent' },
    objects: { '12_7': 'door', '0-2': 'door', '99_0': 'window' },
  })
  expect(displayPositions(value)).toContain('12_7')
  expect(displayPositions(value)).not.toContain('0-1')
  expect(displayPositions(value)).not.toContain('13_0')
  expect(waitingStudents(value, students, '')).toEqual([students.get('s2'), students.get('s3')])
  expect(seatingPayload(placeItem(value, { student: 's2' }, '0_2', students))).toEqual({
    ...value, seats: { ...value.seats, '0_2': 's2' },
  })
})

test('學生可以互換，學生和物件相互阻擋，物件可以覆蓋物件', () => {
  const value = normalizeSeating({ seats: { '0_0': 's1', '0_1': 's2' }, objects: { '0_2': 'door' } })
  const student = { student: 's1', from: '0_0' }
  expect(placeItem(value, student, '0_1', students).seats).toEqual({ '0_0': 's2', '0_1': 's1' })
  expect(placeItem(value, { student: 's3' }, '0_1', students).seats).toEqual({ '0_0': 's1', '0_1': 's3' })
  expect(placeItem(value, student, '0_2', students)).toBe(value)
  expect(placeItem(value, { object: 'window' }, '0_0', students)).toBe(value)
  expect(placeItem(value, { object: 'window' }, '0_2', students).objects).toEqual({ '0_2': 'window' })
  expect(placeItem(value, student, '10_0', students)).toBe(value)
})
