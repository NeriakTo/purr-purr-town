import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import sample from '../../../../docs/revamp/frontend-queue/samples/read-state.json'
import { applyReadRowsInTransaction, listConfirmedRowsByEntity } from '../../data/confirmed-data.js'
import { listReadOperations, listStudentTransactions } from '../../read/read-queries.js'
import {
  getClassState, getLocalLogin, listNeedsAttention, listOperations, openQueueDatabase,
  runStorageTransaction, saveClassState, saveLocalLogin,
} from '../../storage/queue-storage.js'
import { buildDemoLogin, DEMO_REVIEW_SCOPE as scope, DEMO_ROWS, DEMO_SCOPE, seedDemoClass, studentIdOf } from './demo-class.js'
import { seedDemoReview } from './demo-review.js'

const now = new Date(2026, 10, 28, 12).getTime()
const nextDay = new Date(2026, 10, 29, 0, 1).getTime()
const readRows = (db, entity) => listConfirmedRowsByEntity(db, scope, entity)

beforeAll(() => vi.stubGlobal('IDBKeyRange', IDBKeyRange))
afterAll(() => vi.unstubAllGlobals())

it('同一班的版本列、兩條讀取流及 25 個帳戶對得起來', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  expect(await seedDemoReview(db, { now })).toBe(true)
  expect(await getLocalLogin(db)).toEqual({ ...buildDemoLogin(now), accountId: scope.accountId })
  expect((await readRows(db, 'class'))[0].key.class_id).toBe(scope.classId)
  const [task] = await readRows(db, 'task')
  expect(task.value).toMatchObject({ published_on: '2026-11-28', due_on: '2026-11-28', voided: false })
  const submissions = await readRows(db, 'submission')
  expect(submissions).toHaveLength(25)
  for (const [index, row] of submissions.entries()) {
    expect(row.key).toEqual({ task_id: task.key.task_id, student_id: studentIdOf(index + 1) })
    expect(row.value).toEqual({ assignment_active: true, status: index >= 1 && index <= 5 ? 'on_time' : 'pending' })
  }

  const operations = await listReadOperations(db, scope)
  const accounts = await readRows(db, 'account')
  expect(accounts.map(row => row.value)).toEqual(DEMO_ROWS.filter(row => row.entity === 'account').map(row => row.value))
  const seen = []
  for (const [index, account] of accounts.entries()) {
    const transactions = await listStudentTransactions(db, scope, account.key.student_id)
    const amounts = index === 0 ? [1270, 30, -20] : [account.value.balance].filter(Boolean)
    expect(transactions.map(row => row.amount)).toEqual(amounts)
    expect(transactions.reduce((sum, row) => sum + row.earned_delta, 0)).toBe(account.value.total_earned)
    for (const row of transactions) {
      const op = operations.find(op => op.op_id === row.op_id)
      expect(op).toMatchObject({
        ...scope, class_seq: row.class_seq, type: 'points.adjust',
        payload: { student_id: row.student_id, amount: row.amount, reason: row.reason }, committed_at: row.occurred_at,
      })
      expect(row).toMatchObject({ ...scope, kind: 'adjust', origin: 'op', earned_delta: row.amount, effective_at: row.occurred_at })
      expect(Object.keys(row).sort()).toEqual([...Object.keys(sample.transactions.items[0]), 'accountId', 'classId'].sort())
      expect(Object.keys(op).sort()).toEqual([...Object.keys(sample.operations.items[0]), 'accountId', 'classId'].sort())
      seen.push(row)
    }
  }
  expect(seen).toHaveLength(25)
  expect(new Set(seen.map(row => row.transaction_id)).size).toBe(25)
  expect(new Set(seen.map(row => row.op_id)).size).toBe(25)
  expect(operations).toHaveLength(25)
  const state = await getClassState(db, scope)
  expect(state).toMatchObject({ seenSeq: state.readSyncedSeq, appliedSeq: state.readSyncedSeq, notCreated: false })
  expect(state.readSyncedSeq).toBeGreaterThan(operations.at(-1).class_seq)
  expect(await listOperations(db, scope)).toEqual([])
  expect(await listNeedsAttention(db, scope)).toEqual([])
})

it('並行播種和隔日重進保留原交易、已改繳交及較新的版本序號', async () => {
  const factory = new IDBFactory()
  const [db, other] = await Promise.all([openQueueDatabase({ factory }), openQueueDatabase({ factory })])
  await Promise.all([seedDemoReview(db, { now }), seedDemoReview(other, { now: now + 1000 })])
  const original = await listStudentTransactions(db, scope, studentIdOf(1))
  expect(original).toHaveLength(3)
  const [first] = await readRows(db, 'submission')
  await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, [{ ...first, rev: 2, value: { ...first.value, status: 'missing' } }]))
  await saveClassState(db, scope, { seenSeq: 80, appliedSeq: 77, readSyncedSeq: 76 })
  await seedDemoReview(db, { now: now + 2000 })
  expect(await getClassState(db, scope)).toMatchObject({ seenSeq: 80, appliedSeq: 77, readSyncedSeq: 76 })
  await Promise.all([seedDemoReview(db, { now: nextDay }), seedDemoReview(other, { now: nextDay, refresh: true })])
  expect((await readRows(db, 'task')).map(row => row.value.due_on)).toEqual(['2026-11-28', '2026-11-29'])
  expect(await readRows(db, 'submission')).toHaveLength(50)
  expect((await readRows(db, 'submission'))[0]).toMatchObject({ rev: 2, value: { status: 'missing' } })
  expect(await listStudentTransactions(db, scope, studentIdOf(1))).toEqual(original)
  expect(await getClassState(db, scope)).toMatchObject({ seenSeq: 81, appliedSeq: 81, readSyncedSeq: 81 })
})

it('切換兩個示範班不污染舊班，跨日更新尊重另一分頁切換，真登入連到期也會保留', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  await seedDemoClass(db, { now })
  const legacy = await getLocalLogin(db)
  expect(await seedDemoReview(db, { now })).toBe(true)
  await seedDemoClass(db, { now })
  expect(await seedDemoReview(db, { now: nextDay, refresh: true })).toBe(false)
  expect(await getLocalLogin(db)).toEqual(legacy)
  expect(await listConfirmedRowsByEntity(db, DEMO_SCOPE, 'task')).toEqual([])
  expect(await listStudentTransactions(db, DEMO_SCOPE, studentIdOf(1))).toEqual([])
  const real = { ...legacy, accountId: 'teacher-real', token: 'a'.repeat(64), requiresLogin: true }
  await saveLocalLogin(db, real)
  expect(await seedDemoReview(db, { now: nextDay })).toBe(false)
  expect(await getLocalLogin(db)).toEqual(real)
  expect(await readRows(db, 'task')).toHaveLength(1)
})

it('交易途中失敗時撤銷登入及已寫的列與明細，重試後才完整出現', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  await seedDemoClass(db, { now })
  const put = IDBObjectStore.prototype.put
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (...args) {
    if (this.name === 'readTransactions' && args[0].class_seq === 3) throw new Error('測試中斷')
    return put.apply(this, args)
  })
  try {
    await expect(seedDemoReview(db, { now })).rejects.toThrow('測試中斷')
  } finally {
    spy.mockRestore()
  }
  expect((await getLocalLogin(db)).accountId).toBe(DEMO_SCOPE.accountId)
  expect(await readRows(db, 'class')).toEqual([])
  expect(await listReadOperations(db, scope)).toEqual([])
  expect(await listStudentTransactions(db, scope, studentIdOf(1))).toEqual([])
  expect(await seedDemoReview(db, { now })).toBe(true)
  expect(await readRows(db, 'task')).toHaveLength(1)
  expect(await listStudentTransactions(db, scope, studentIdOf(1))).toHaveLength(3)
})
