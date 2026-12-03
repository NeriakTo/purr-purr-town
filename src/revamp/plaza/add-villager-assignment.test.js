import { expect, test } from 'vitest'
import { checkinModel, STATUSES } from '../checkin/checkin-model.js'
import { correctionRoster, trackedCorrections } from '../correction/correction-model.js'
import { applyReadRowsInTransaction, applyReceiptInTransaction, observeSubmitSequenceInTransaction,
  RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { createOperation, projectors } from '../ops/index.js'
import { passportModel } from '../passport/passport-model.js'
import { login, scope, testDatabase } from '../read/read-fixtures.test-helper.js'
import { withTaskAssignments } from '../read/task-assignments.js'
import { waitingStudents } from '../seating/seating-model.js'
import { readSeating } from '../seating/seating-write.js'
import { markSending, writeReceipts } from '../sender/sender-storage.js'
import { withScopeLogin } from '../session/login-identity.js'
import { readShop } from '../shop/shop-data.js'
import { buildShop } from '../shop/shop-model.js'
import { listNeedsAttention, listOperations, removeOperation, runStorageTransaction, saveClassState, saveLocalLogin,
  serializeEntityKey } from '../storage/queue-storage.js'
import { canRecord, cardIndex, cardState } from '../student-mode/student-mode-model.js'
import { buildTaskOverview } from '../task-overview/task-overview-model.js'
import { buildTodayTasks } from '../today/today-model.js'
import { readWealth } from '../wealth/wealth-data.js'
import { wealthModel, wealthRanking } from '../wealth/wealth-model.js'
import { buildPlaza, NOT_ASSIGNED, plazaTaskStatus } from './plaza-model.js'

const date = '2026-12-02'
const row = (entity, key, value) => ({ entity, key, entityKey: serializeEntityKey(key), rev: 1, basis_rev: 1, value })
const oldStudent = (id, seat_number) => row('student', { student_id: id }, {
  name: '測試0' + seat_number, seat_number, group_key: 'A', enrollment_status: 'enrolled',
})
const publication = (task_id, assignee_ids) => ({ type: 'task.create', payload: { task_id, assignee_ids } })
const task = id => row('task', { task_id: id }, { title: id, due_on: date, published_on: date, task_type: '作業' })
const submit = (task_id, student_id, status) => row('submission', { task_id, student_id }, { status, assignment_active: true })

test('新增拒收保存原件與名冊補讀水位，補讀沿用原工作階段及清除代次', async () => {
  const db = await testDatabase()
  const accountLogin = { ...login, workspaceId: '測試工作階段' }
  const current = withScopeLogin({ ...scope, clearGeneration: 1 }, accountLogin)
  const applier = { stores: RECEIPT_APPLY_STORES, applyReceipt: applyReceiptInTransaction,
    observeSubmitSequence: observeSubmitSequenceInTransaction }
  try {
    await saveLocalLogin(db, accountLogin)
    await saveClassState(db, scope, { clearGeneration: 1, seenSeq: 1, readSyncedSeq: 1 })
    const { operation } = await createOperation(db, current, 'student.add', { seat_number: 26, name: '測試26' },
      { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() })
    const { op_id } = operation
    expect(await markSending(db, current, [op_id], Date.now, new AbortController().signal)).toBeTruthy()
    const receipt = { op_id, status: 'rejected', code: 'INVALID_PAYLOAD', class_seq: null, changes: [] }
    const decision = { submitClassSeq: 2, actions: [{ op_id, type: 'needs_attention', code: receipt.code,
      level: 'receipt', receipt, programmerError: true }] }
    const result = await writeReceipts(db, current, decision, applier, Date.now)
    expect(result.read).toMatchObject({ ...scope, clearGeneration: 1 })
    expect(result.read.login).toEqual(current.login)
    expect(await listOperations(db, current)).toEqual([])
    expect(await listNeedsAttention(db, current)).toMatchObject([
      { op_id, operation: { payload: operation.payload }, receipt, rosterRequiredSeq: 2 },
    ])
  } finally {
    db.close()
  }
})

test('明確指派的全班及個別舊作業在新增前後的四階段保留計數與名單', () => {
  const correction = row('correction', { correction_id: 'existing' }, {
    task_id: 'whole', student_id: 's2', status: 'pending', due_on: date,
  })
  const confirmed = [oldStudent('s1', 1), oldStudent('s2', 2), task('whole'), task('part'), correction,
    submit('whole', 's1', 'on_time'), submit('whole', 's2', 'missing'), submit('part', 's1', 'on_time')]
  const oldPublications = [publication('whole', ['s1', 's2']), publication('part', ['s1'])]
  const add = { op_id: 'test-add', type: 'student.add', status: 'queued',
    payload: { student_id: 'new', name: '測試26', seat_number: 26, group_key: 'A' } }
  const saved = [...confirmed, ...projectors['student.add'](add, () => null).map(change => ({
    ...row(change.entity, change.key, change.value), last_op_id: add.op_id,
  }))]
  const decorate = (rows, queue, stream, readSyncedSeq) =>
    withTaskAssignments(projectRows(rows, queue, projectors).rows, rows, queue, stream, { readSyncedSeq, seenSeq: 5 })
  const base = decorate(confirmed, [], oldPublications, 4)
  const originalPlaza = buildPlaza({ rows: base, date })
  const originalToday = buildTodayTasks({ rows: base, date }).cards
  expect(checkinModel(base, 'whole', date).assignment).toBe('全班')
  for (const [label, rows, queue, stream, seq] of [
    ['入列', confirmed, [add], oldPublications, 4],
    ['成立未補讀', saved, [], oldPublications, 4],
    ['補讀後', saved, [], [...oldPublications, add], 5],
    ['重整', structuredClone(saved), [], structuredClone([...oldPublications, add]), 5],
  ]) {
    const current = decorate(rows, queue, stream, seq)
    const plaza = buildPlaza({ rows: current, date })
    expect(plaza.counts, label).toEqual(originalPlaza.counts)
    expect(plaza.squads[0], label).toMatchObject({ counted: 3, done: 2 })
    expect(buildTodayTasks({ rows: current, date }).cards, label).toEqual(originalToday)
    expect(trackedCorrections(current, correctionRoster(current)), label).toEqual(trackedCorrections(base, correctionRoster(base)))
    const overview = buildTaskOverview({ rows: current, confirmed: rows, queue })
    expect(overview.students.find(person => person.id === 'new'), label).toMatchObject({ tasks: [], corrections: [] })
    const passport = passportModel({ rows: current, confirmed: rows, effects: [] }, 'new', date, date)
    expect(passport, label).toMatchObject({ corrections: [], current: [], history: [], total: 0, done: 0,
      balance: queue.length ? undefined : 0 })
    for (const [id, summary] of [['whole', '選了 2 人'], ['part', '選了 1 人']]) {
      expect(plazaTaskStatus(plaza.taskStatuses, id, 'new'), label).toBe(NOT_ASSIGNED)
      const teacher = checkinModel(current, id, date)
      expect(teacher.assignment, label).toBe(summary)
      expect(STATUSES[teacher.people.find(person => person.id === 'new').status][0], label).toBe('沒有這份作業')
      const student = cardState(cardIndex(current, new Set(), id), 'new')
      expect(student.text, label).toBe('沒有這份作業')
      expect(canRecord(student, 'missing'), label).toBeFalsy()
    }
  }
  const following = decorate([...saved, task('next'), submit('next', 'new', 'pending')], [],
    [...oldPublications, add, publication('next', ['new'])], 5)
  expect(canRecord(cardState(cardIndex(following, new Set(), 'next'), 'new'), 'missing')).toBe(true)
})

test('暫列村民可排座位，確認前不進財富榜及商店，成立後以零點顯示', async () => {
  const db = await testDatabase()
  const options = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }
  const seating = row('seating', { class_id: scope.classId }, { rows: 2, cols: 2, seats: { '0_0': 's1' } })
  const apply = rows => runStorageTransaction(db, ['confirmedRows', 'localLogin'], 'readwrite',
    tx => applyReadRowsInTransaction(tx, scope, rows))
  const shop = async () => buildShop((await readShop(db, scope)).confirmed).students
  const wealth = async () => wealthRanking(wealthModel(await readWealth(db, scope)).students, 'all')
  try {
    await saveLocalLogin(db, { ...login, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    await saveClassState(db, scope, { readSyncedSeq: 1, seenSeq: 1 })
    await apply([oldStudent('s1', 1), seating])
    const original = await readSeating(db, scope)
    const projected = await createOperation(db, scope, 'student.add', { seat_number: 26, name: '測試26' }, options)
    expect(projected.kind).toBe('created')
    const { operation } = projected
    const { student_id: id } = operation.payload
    const pending = await readSeating(db, scope)
    expect(pending.base).toEqual(original.base)
    expect(waitingStudents(pending.base.value, pending.students, '').map(student => student.id)).toEqual([id])
    expect((await shop()).map(student => student.id)).not.toContain(id)
    expect((await wealth()).rows.map(student => student.id)).not.toContain(id)
    await apply(projectors['student.add'](operation, () => null).map(change => ({
      ...change, rev: 1, basis_rev: 1, last_op_id: operation.op_id,
    })))
    await removeOperation(db, scope, operation.op_id)
    expect([...((await readSeating(db, scope)).students.values())].filter(student => student.id === id)).toHaveLength(1)
    expect((await shop()).find(student => student.id === id)).toMatchObject({ balance: 0 })
    expect((await wealth()).rows.find(student => student.id === id)).toMatchObject({ balance: 0, totalEarned: 0 })
  } finally {
    db.close()
  }
})
