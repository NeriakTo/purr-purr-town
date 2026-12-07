import { describe, expect, it } from 'vitest'
import { originalSeatingMarks, restoreOriginalSeating } from './seating-original.js'
import { normalizeSeating } from './seating-model.js'

const students = new Map(['a', 'b', 'c', 'd', 'e', 'f'].map((id, index) =>
  [id, { id, seat: index + 1, name: `測試0${index + 1}` }]))
const change = (field, before) => ({ field, before })
const seat = (id, before, after = null) => ({ field: 'seat', student: { id }, before, after })
const restore = (value, changes) => restoreOriginalSeating(normalizeSeating(value), changes, students)

it('延伸原座位到既有尺寸上限，超出可用格線的歷史鍵不撐開畫面', () => {
  const value = normalizeSeating({ rows: 4, cols: 4, seats: { '0_0': 'a', '0_1': 'b' } })
  const marks = originalSeatingMarks(value, [seat('a', '49_49'), seat('b', '50_50')], students)
  expect([marks.rows, marks.cols]).toEqual([50, 50])
  expect([...marks.prior.keys()]).toEqual(['49_49'])
  expect([...marks.moved]).toEqual(['0_0', '0_1'])
})

describe('座位表排回小野修改前', () => {
  it('同時排回三人連鎖、補回被移出的學生並移出原本沒座位的學生', () => {
    const { value, blocked } = restore({
      rows: 2, cols: 3, seats: { '0_1': 'a', '0_2': 'b', '1_0': 'c', '1_1': 'd' },
    }, [seat('a', '0_0'), seat('b', '0_1'), seat('c', '0_2'), seat('d', null), seat('e', '1_1')])
    expect(value.seats).toEqual({ '0_0': 'a', '0_1': 'b', '0_2': 'c', '1_1': 'e' })
    expect(blocked).toEqual([])
  })

  it('兩位學生對調仍可各自排回', () => {
    const { value, blocked } = restore({ seats: { '1_1': 'b', '2_2': 'a' } },
      [seat('a', '1_1', '2_2'), seat('b', '2_2', '1_1')])
    expect(value.seats).toEqual({ '1_1': 'a', '2_2': 'b' })
    expect(blocked).toEqual([])
  })

  it('恢復歷史行列、視角與整份物件，縮回時使用既有名冊規則', () => {
    const objects = { '0_0': 'obj_original' }
    const custom = [{ id: 'obj_original', name: '合成原物件' }]
    const { value } = restore({
      rows: 4, cols: 2, seats: { '1_1': 'a', '3_0': 'b', '3_1': 'outside' },
      objects: { '0_1': 'door' }, custom_objects: [{ id: 'obj_later', name: '合成後加物件' }],
    }, [change('rows', 2), change('cols', 4), change('view', 'student'), change('objects', objects),
      change('custom_objects', custom), seat('a', '1_3'), seat('outside', '0_1')])
    expect(value).toEqual({ rows: 2, cols: 4, view: 'student', seats: { '1_3': 'a', '3_1': 'outside' },
      objects, custom_objects: custom })
    expect(restore({ rows: 2, cols: 2 }, [change('rows', 4), seat('e', '3_1')]).value.seats).toEqual({ '3_1': 'e' })
  })

  it('被未換位學生與排回的物件擋住時，保留受阻者以及連鎖受阻者', () => {
    const seats = { '0_0': 'f', '0_1': 'a', '0_2': 'b', '1_0': 'c', '1_1': 'd', '1_2': 'e' }
    const { value, blocked } = restore({ seats, objects: { '2_0': 'window' } }, [
      seat('a', '0_0'), seat('b', '0_1'), seat('c', '0_2'), seat('d', '2_1'), seat('e', null),
      change('objects', { '2_1': 'door' }),
    ])
    expect(value.seats).toEqual({ '0_0': 'f', '0_1': 'a', '0_2': 'b', '1_0': 'c', '1_1': 'd' })
    expect(blocked).toEqual(['a', 'b', 'c', 'd'])
    const marks = originalSeatingMarks(value, [seat('a', '0_0'), seat('e', null)], students)
    expect([...marks.moved]).toEqual(['0_1'])
    expect(marks.prior.get('0_0')).toBe(students.get('a'))
  })

  it('首次存檔不變動資料，且保留歷史中沒有列到的欄位', () => {
    const value = normalizeSeating({ rows: 4, seats: { '3_0': 'a' }, objects: { '3_1': 'door' } })
    expect(restoreOriginalSeating(value, [{ field: 'rows', after: 3 }], students)).toEqual({ value, blocked: [] })
    expect(restoreOriginalSeating(value, [change('rows', 2)], students).value)
      .toEqual({ ...value, rows: 2, seats: {} })
  })
})
