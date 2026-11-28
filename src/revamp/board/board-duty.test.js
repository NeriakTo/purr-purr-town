import 'fake-indexeddb/auto'
import { beforeEach, expect, test, vi } from 'vitest'
import { createOperation } from '../ops/index.js'
import { openQueueDatabase, saveLocalLogin, listOperations } from '../storage/queue-storage.js'
import { createBoardWriter } from './board-write.js'
import { confirmedDutyPay, latestBoardOperations, operationTarget } from './board-status.js'

const date = '2026-11-15'
const scope = { accountId: 'teacher', classId: 'class' }
const operation = (type, payload, op_id, extra) => ({ ...scope, type, payload, op_id, ...extra })
const pay = operation('duty.pay', { date }, 'pay', { class_seq: 8 })
const transaction = (student_id, amount, extra) => ({
  ...scope, student_id, amount, op_id: 'pay', kind: 'payroll',
  transaction_id: student_id, class_seq: 8, ...extra,
})
let db

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, scope)
})

test('連續按同一入口只建一筆，待送名單攔住發薪', async () => {
  const options = { randomUUID: () => crypto.randomUUID(), now: () => 0 }
  const committed = vi.fn()
  const write = createBoardWriter({ db, scope, isCurrent: () => true, create: createOperation, options, committed })
  const roster = { date, student_ids: ['3', '12'] }
  const outcomes = await Promise.all([
    write('duty.set', roster), write('duty.set', roster), write('duty.pay', { date }),
  ])
  expect(outcomes.filter(result => result?.kind === 'created')).toHaveLength(1)
  expect(await write('duty.set', roster)).toBeUndefined()
  expect(await write('duty.pay', { date })).toBeUndefined()
  expect(await listOperations(db, scope)).toMatchObject([{ type: 'duty.set', expect: { rev: 0 }, payload: roster }])
  expect(committed).toHaveBeenCalledOnce()
})

test('等候佇列時切換帳班，不建立舊畫面的操作', async () => {
  let active = true
  const create = vi.fn()
  const write = createBoardWriter({ db, scope, isCurrent: () => active, create })
  const pending = write('duty.pay', { date })
  active = false
  expect(await pending).toBeUndefined()
  expect(create).not.toHaveBeenCalled()
})

test('交易只取同帳班、同日、同原操作，並排除沖回的原發', () => {
  const paid = confirmedDutyPay(scope, date, [pay,
    operation('duty.pay', { date: '2026-11-18' }, 'later', { class_seq: 8 }),
    operation('duty.pay', { date }, 'other', { classId: 'other', class_seq: 8 }),
  ], [
    transaction('a', 83), transaction('b', 90),
    transaction('c', 99, { op_id: 'later' }),
    transaction('d', 99, { op_id: 'other' }),
    transaction('e', 99, { accountId: 'other' }),
    transaction('f', 99, { op_id: 'unrelated' }),
    transaction('g', 77),
    transaction('g', -77, { op_id: 'reversal', kind: 'reversal', root_transaction_id: 'g', transaction_id: 'x' }),
  ])
  expect(paid).toEqual({ a: 83, b: 90 })
})

test('待處理以原操作目標與編號判定，較新的同類操作優先', () => {
  const old = operation('duty.set', { date }, 'old', { client_seq: 1 })
  const newer = operation('duty.set', { date }, 'new', { client_seq: 2 })
  const item = (op, patch) => ({ ...scope, op_id: op.op_id, operation: op, receipt: { op_id: op.op_id, status: 'rejected' }, ...patch })
  const key = operationTarget(old)
  expect(latestBoardOperations(scope, [newer], [item(old)]).get(key)).toEqual({ operation: newer, pending: true })
  expect(latestBoardOperations(scope, [], [item(old)]).get(key)?.rejection?.op_id).toBe('old')
  expect(latestBoardOperations(scope, [], [
    item(old, { receipt: { op_id: 'unrelated', status: 'rejected' } }),
    item(old, { accountId: 'other' }),
    item({ ...old, classId: 'other' }),
  ]).size).toBe(0)
})
