import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { test, expect } from 'vitest'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { listOperations, openQueueDatabase, runStorageTransaction, saveLocalLogin } from '../storage/queue-storage.js'
import { readSeating, saveSeating, seatingBasis, sameSeatingBasis } from './seating-write.js'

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

test('舊座位表入列前移除格線內外同格物件，保留學生與原版本', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  const scope = { accountId: '測試帳號', classId: '測試班級' }
  const seats = { '0_0': '學生甲', '6_8': '學生乙' }
  const original = { ...value, seats, objects: { '0_0': 'door', '6_8': 'window', '0_1': 'chair' } }
  try {
    await saveLocalLogin(db, { accountId: scope.accountId, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx => applyReadRowsInTransaction(tx, scope, [
      { entity: 'class', key: { class_id: scope.classId }, rev: 1, value: { status: 'active' } },
      { entity: 'seating', key: { class_id: scope.classId }, rev: 3, value: original },
    ]))
    const { base } = await readSeating(db, scope)
    expect(await saveSeating(db, scope, base, base.value, () => true, () => undefined))
      .toMatchObject({ kind: 'created' })
    const operations = await listOperations(db, scope)
    expect(operations).toMatchObject([{ type: 'seating.save', expect: { rev: 3 } }])
    expect(operations[0].payload).toEqual({ ...original, objects: { '0_1': 'chair' } })
    expect(base.value).toEqual(original)
  } finally {
    db.close()
  }
})
