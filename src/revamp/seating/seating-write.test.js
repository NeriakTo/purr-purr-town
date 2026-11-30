import { test, expect } from 'vitest'
import { seatingBasis, sameSeatingBasis } from './seating-write.js'

const value = { rows: 6, cols: 8, view: 'teacher', seats: {}, objects: {}, custom_objects: [] }
const previous = { rev: 3, value, pendingOperations: [] }

test('只有確認缺列才用零版，已存列用確認版本，待送尾端用相依版本', () => {
  expect(seatingBasis(undefined, false)).toBeNull()
  expect(seatingBasis(undefined, true)).toMatchObject({ expect: { rev: 0 } })
  expect(seatingBasis({ ...previous, incomplete: true }, true)).toBeNull()
  expect(seatingBasis(previous, true)).toMatchObject({ expect: { rev: 3 } })
  expect(seatingBasis({ ...previous, pendingOperations: [{ op_id: 'first' }, { op_id: 'last' }] }, true))
    .toMatchObject({ expect: { after_op: 'last' } })
})

test('舊草稿只接受同一前置操作或可驗證的成立和無異動收據', () => {
  const before = seatingBasis({ ...previous, pendingOperations: [{ op_id: 'first' }] }, true)
  const same = seatingBasis({ ...previous, pendingOperations: [{ op_id: 'first' }] }, true)
  const committed = seatingBasis({ ...previous, rev: 4, last_op_id: 'first' }, true)
  const unchanged = seatingBasis(previous, true)
  expect(sameSeatingBasis(before, same)).toBe(true)
  expect(sameSeatingBasis(before, committed, { status: 'committed', op_id: 'first' })).toBe(true)
  expect(sameSeatingBasis(before, unchanged, { status: 'committed', code: 'NOOP', op_id: 'first' })).toBe(true)
  expect(sameSeatingBasis(before, committed)).toBe(false)
  expect(sameSeatingBasis(before, unchanged, { status: 'rejected', op_id: 'first' })).toBe(false)
  expect(sameSeatingBasis(before, seatingBasis({ ...previous, rev: 5, last_op_id: 'another' }, true),
    { status: 'committed', code: 'NOOP', op_id: 'first' })).toBe(false)
})
