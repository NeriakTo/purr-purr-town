import { expect, test } from 'vitest'
import {
  clearSeats, displayPositions, normalizeSeating, placeItem, releasedSeatNotice, removeCustomObject, resizeSeating,
  seatingPayload, waitingStudents,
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

test('物件放上空位時讓出名冊外學生的保留座位', () => {
  const value = normalizeSeating({ seats: { '0_0': 's1', '0_1': 'absent' } })
  expect(placeItem(value, { object: 'door' }, '0_1', students)).toEqual({
    ...value, seats: { '0_0': 's1' }, objects: { '0_1': 'door' },
  })
  expect(value.seats).toEqual({ '0_0': 's1', '0_1': 'absent' })
})

test('縮格保留學生，並移除仍與保留座位同格的物件', () => {
  const value = normalizeSeating({
    seats: { '0_0': 'absent', '5_0': 'another', '6_8': 'outside' },
    objects: { '0_0': 'door', '5_0': 'window', '6_8': 'chair', '0_1': 'cabinet' },
  })
  expect(resizeSeating(value, 'rows', 1, students)).toEqual({
    ...value, rows: 1, objects: { '0_1': 'cabinet' },
  })
})

test('清空保留名冊外座位，並移除格線外同格物件', () => {
  const value = normalizeSeating({
    seats: { '0_0': 'absent', '0_1': 's1', '6_8': 'outside' },
    objects: { '0_0': 'door', '6_8': 'chair', '6_9': 'cabinet' },
  })
  expect(clearSeats(value, students)).toEqual({
    ...value, seats: { '0_0': 'absent', '6_8': 'outside' }, objects: { '6_9': 'cabinet' },
  })
})

test('從舊同格座位交換學生後保留學生並移除原格物件', () => {
  const value = normalizeSeating({
    seats: { '0_0': 's1', '0_1': 's2' }, objects: { '0_0': 'door', '0_2': 'chair' },
  })
  expect(placeItem(value, { student: 's1', from: '0_0' }, '0_1', students)).toEqual({
    ...value, seats: { '0_0': 's2', '0_1': 's1' }, objects: { '0_2': 'chair' },
  })
})

test('學生放到舊物件值為空的格子會清除物件鍵', () => {
  const value = normalizeSeating({ objects: { '0_0': null, '0_1': 'door' } })
  expect(placeItem(value, { student: 's1' }, '0_0', students)).toEqual({
    ...value, seats: { '0_0': 's1' }, objects: { '0_1': 'door' },
  })
})

test('讓出保留座位的提示：有座號寫座號與姓名，沒有座號只寫姓名，拿不到姓名寫一個', () => {
  expect(releasedSeatNotice({ id: 'r1', seat: 3, name: '測試03' })).toBe('3號 測試03的保留座位已讓出')
  expect(releasedSeatNotice({ id: 'r2', seat: null, name: '測試04' })).toBe('測試04的保留座位已讓出')
  expect(releasedSeatNotice({ id: 'r3', name: ' 測試05 ' })).toBe('測試05的保留座位已讓出')
  expect(releasedSeatNotice({ id: 'r4', seat: 6, name: '  ' })).toBe('1 個保留座位已讓出')
  expect(releasedSeatNotice(undefined)).toBe('1 個保留座位已讓出')
})
