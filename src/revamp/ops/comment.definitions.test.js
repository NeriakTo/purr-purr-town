import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { projectRows } from '../data/predicted-data.js'
import { listOperations, openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'
import { createOperation, projectors } from './index.js'

const scope = { accountId: '測試帳號', classId: '測試班' }
const key = { student_id: '測試01', semester: '114-2' }
const options = { now: Date.now, randomUUID }

async function withQueue(work) {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await work((type, fields) => createOperation(db, scope, type, { ...key, ...fields }, options), db)
  } finally {
    db.close()
  }
}

test('存檔與鎖定同列串接，合法清空及兩個鎖各自保留', () => withQueue(async create => {
  const save = await create('comment.save', { observation: '', expect: { rev: 0 } })
  expect(save).toMatchObject({ kind: 'created', operation: { payload: { ...key, observation: '' }, expect: { rev: 0 } } })
  const lock = await create('comment.set_lock', { comment_locked: true, motto_locked: false, expect: { after_op: save.operation.op_id } })
  expect(lock).toMatchObject({ kind: 'created', operation: { payload: { ...key, comment_locked: true, motto_locked: false }, expect: { after_op: save.operation.op_id } } })
  expect(projectRows([], [save.operation, lock.operation], projectors).rows).toMatchObject([
    { entity: 'comment', key, value: { observation: '', comment_locked: true, motto_locked: false } },
  ])
}))

test.each([
  ['comment.save', { semester: '114-3', comment: '字' }, 'semester'],
  ['comment.save', {}, 'payload'],
  ['comment.save', { comment: '字'.repeat(2001) }, 'comment'],
  ['comment.save', { observation: '字'.repeat(5001) }, 'observation'],
  ['comment.save', { motto: '字'.repeat(201) }, 'motto'],
  ['comment.save', { motto: '\u0000' }, 'motto'],
  ['comment.save', { comment: '字', expect: { rev: 0, after_op: '多餘' } }, 'expect'],
  ['comment.set_lock', { comment_locked: true }, 'motto_locked'],
])('%s 非法輸入拒絕入列', (type, fields, field) => withQueue(async (create, db) => {
  expect(await create(type, { expect: { rev: 1 }, ...fields })).toMatchObject({ kind: 'invalid_input', field })
  expect(await listOperations(db, scope)).toEqual([])
}))
