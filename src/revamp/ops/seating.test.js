import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { createOperation, describeTargets, projectors } from './index.js'
import { projectRows } from '../data/predicted-data.js'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { openQueueDatabase, runStorageTransaction, saveLocalLogin, serializeEntityKey } from '../storage/queue-storage.js'

const classId = 'class-a'
const scope = { accountId: 'teacher-a', classId }
const options = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }
const input = { rows: 13, cols: 8, view: 'teacher', seats: { '0_0': 'student-a' }, objects: {}, custom_objects: [] }

async function database() {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId })
  await runStorageTransaction(db, ['localLogin', 'confirmedRows', 'classState'], 'readwrite', tx => applyReadRowsInTransaction(tx, scope, [
    { entity: 'student', key: { student_id: 'student-a' }, rev: 1, value: { enrollment_status: 'enrolled' } },
  ]))
  return db
}

test('座位操作輸出六欄、單列目標與可串接版本，空資料取代舊值', async () => {
  const db = await database()
  try {
    const first = await createOperation(db, scope, 'seating.save', { ...input, expect: { rev: 0 } }, options)
    expect(first).toMatchObject({ kind: 'created', operation: { classId, payload: input, expect: { rev: 0 } } })
    const target = { entity: 'seating', key: { class_id: classId } }
    expect(await describeTargets(first.operation)).toEqual({ targets: [target], expectTarget: target })
    const empty = { ...input, seats: {} }
    const second = await createOperation(db, scope, 'seating.save', { ...empty, expect: { after_op: first.operation.op_id } }, options)
    expect(second).toMatchObject({ kind: 'created', operation: { payload: empty, expect: { after_op: first.operation.op_id } } })
    const unrelated = { entity: 'class', entityKey: serializeEntityKey({ class_id: classId }), value: { name: '測試班' } }
    const result = projectRows([unrelated], [first.operation, second.operation], projectors)
    expect(result.rows).toMatchObject([unrelated, { ...target, value: empty }])
    expect(result.unprojectedOperations).toEqual([])
  } finally { db.close() }
})

test('座位操作驗尺寸、欄位形狀與重複學生，拒絕在另一班建立', async () => {
  const db = await database()
  try {
    const submit = values => createOperation(db, scope, 'seating.save', { ...input, expect: { rev: 0 }, ...values }, options)
    for (const [patch, field] of [
      [{ rows: 51 }, 'rows'], [{ cols: 1.2 }, 'cols'], [{ view: '' }, 'view'], [{ objects: [] }, 'objects'],
      [{ seats: { '0_0': 'student-a', '0_1': 'student-a' } }, 'seats'], [{ custom_objects: {} }, 'custom_objects'],
    ]) {
      expect(await submit(patch)).toMatchObject({ kind: 'invalid_input', field })
    }
    expect(await submit({ class_id: 'class-b' })).toEqual({ kind: 'class_mismatch' })
  } finally { db.close() }
})
