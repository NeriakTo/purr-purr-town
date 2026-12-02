import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClass, createOperation, createOperationBatch, projectors } from './index.js'
import { applyReadRowsInTransaction, listConfirmedRows } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { planCheckin } from '../checkin/checkin-model.js'
import { openDraft, readCheckin, submitCheckin, updateDraft } from '../checkin/checkin-storage.js'
import { createCorrectionBatch } from '../correction/correction-results.js'
import { saveStudentStatus } from '../student-mode/student-mode-data.js'
import {
  createOperations, getClassState, getLocalLogin, listOperations, listUnavailableLocalClasses, removeOperation,
  clearLocalClass, deleteDraftInTransaction, getDraft, readLocalClassClear, runStorageTransaction,
  saveAccountSetting, saveClassState, saveDraft, saveLocalLogin,
} from '../storage/queue-storage.js'
import { PIN_SETTING } from '../pin/pin-data.js'
import { fixture, http, until } from '../sender/settlement-fixtures.test-helper.js'
import { lookupOperations } from '../sender/lookup.js'
import { requestCancellation, retryCancellation } from '../sender/cancellation.js'
import { writeReceipts } from '../sender/sender-storage.js'
import { createReadSync } from '../read/read-sync.js'
import { deferred } from '../read/read-fixtures.test-helper.js'

let f
beforeEach(async () => { f = await fixture() })
afterEach(async () => { await f.close() })

const input = { name: '測試班01', teacher_name: '測試01', alias: '測試村01', school_year: '115', student_count: 2 }
const options = { randomUUID: () => crypto.randomUUID(), now: Date.now }
const allocate = (login, values = input, extra) => createClass(f.db, { accountId: login.accountId, login }, values,
  { ...options, ...extra })

async function create() {
  const login = await getLocalLogin(f.db)
  const { classId, operation } = await allocate(login)
  return { scope: { accountId: login.accountId, classId, login }, operation }
}

function receipt(operation, status, code) {
  const committed = status === 'committed'
  return {
    op_id: operation.op_id, status, code, replayed: false, class_seq: committed ? 1 : null,
    committed_at: committed ? new Date().toISOString() : null, changes: [], warnings: [],
    result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
  }
}

function submit(operation, action) {
  const scope = { accountId: operation.accountId, classId: operation.classId }
  return writeReceipts(f.db, scope, { actions: [{ op_id: operation.op_id, ...action }] }, f.context.receiptApplier, options.now)
}

const rejection = operation => submit(operation, {
  type: 'needs_attention', code: 'SCOPE_FORBIDDEN', receipt: receipt(operation, 'rejected', 'SCOPE_FORBIDDEN'),
})
const listItem = class_id => ({ class_id, class_seq: 1, rev: 1, last_export_at: null,
  value: { name: input.name, alias: input.alias, status: 'active' } })
const sync = send => createReadSync({ db: f.db, transport: { send }, now: options.now })
const list = (scope, classes = []) => sync(async () => http({ classes })).readClasses(scope.accountId)
const observe = scope => getClassState(f.db, scope)
const update = scope => createOperations(f.peer, scope, [{ type: 'demo', payload: {} }])

async function createWithTask(assignments, status = 'on_time') {
  const { scope, operation } = await create()
  const date = '2026-12-02'
  const taskId = crypto.randomUUID()
  const task = { entity: 'task', key: { task_id: taskId }, rev: 1,
    value: { title: '測試原作業', task_type: '作業', published_on: date, due_on: date, voided: false } }
  const submissions = operation.payload.student_ids.map((student_id, index) => ({
    entity: 'submission', key: { task_id: taskId, student_id }, rev: 1,
    value: { status, assignment_active: assignments[index] },
  }))
  await runStorageTransaction(f.db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, [task, ...submissions]))
  return { scope, operation, taskId, date }
}

async function uncreatedWithTask(assignments) {
  const { scope, operation, taskId, date } = await createWithTask(assignments)
  await rejection(operation)
  await list(scope)
  const data = await readCheckin(f.peer, scope, { taskId, date })
  expect(data.state.notCreated).toBe(true)
  expect(await listOperations(f.db, scope)).toEqual([])
  return data.model
}

it('未建成班的點收保留原名冊及點收狀態', async () => {
  const model = await uncreatedWithTask([true, true])
  expect(model.people.map(person => [person.name, person.status])).toEqual([
    ['1號村民', 'on_time'], ['2號村民', 'on_time'],
  ])
})

it.each([
  [[true, true], '全班'],
  [[true, false], '選了 1 人'],
])('未建成班以全部原班村民計算指派摘要（%s）', async (statuses, expected) => {
  expect((await uncreatedWithTask(statuses)).assignment).toBe(expected)
})

it('未建成拒絕各種寫入交易，舊分頁的點收草稿仍在', async () => {
  const { scope, operation, taskId, date } = await createWithTask([true, true], 'pending')
  const [studentId] = operation.payload.student_ids
  const { model, draft } = await openDraft(f.peer, scope, taskId, date)
  const expected = planCheckin(model, draft)
  expect(expected.items).toHaveLength(2)
  const before = await listConfirmedRows(f.db, scope)
  await rejection(operation)
  await list(scope)
  expect(await observe(scope)).toMatchObject({ notCreated: true })
  const blocked = { kind: 'storage_error', code: 'CLASS_NOT_CREATED' }

  expect(await createOperationBatch(f.peer, scope, [{ type: 'task.create', input: {
    title: '測試不得發布', task_type: '作業', published_on: date, due_on: date, assignee_ids: [studentId],
  } }], options)).toMatchObject(blocked)
  expect(await submitCheckin(f.peer, scope, model, draft.generation, expected)).toMatchObject(blocked)
  expect(await saveStudentStatus(f.peer, scope, {
    task_id: taskId, student_id: studentId, status: 'on_time',
  }, { date, viewIsCurrent: () => true })).toMatchObject(blocked)
  expect(await createOperation(f.peer, scope, 'duty.set', { date, student_ids: [studentId] }, options)).toMatchObject(blocked)
  expect(await createCorrectionBatch(f.peer, scope, [{ type: 'correction.require',
    input: { task_id: taskId, student_id: studentId, due_on: null, note: null },
  }], model.title, options)).toMatchObject(blocked)
  expect(await createOperation(f.peer, scope, 'task.update', {
    task_id: taskId, title: '測試不得修改',
  }, options)).toMatchObject(blocked)

  await expect(updateDraft(f.peer, scope, taskId, draft.generation, { ...draft, choice: 'late' }))
    .rejects.toMatchObject({ code: 'CLASS_NOT_CREATED' })
  expect((await readCheckin(f.db, scope)).drafts.get(taskId)).toEqual(draft)
  expect(await listOperations(f.db, scope)).toEqual([])
  expect(await listConfirmedRows(f.db, scope)).toEqual(before)
})

it('拒絕立即防寫，清單證實缺席才標記，原名冊仍可查閱，重新列班才解除', async () => {
  const { scope, operation } = await create()
  await saveDraft(f.db, scope, '測試草稿01', { keep: true })
  await list(scope)
  expect(await observe(scope)).toMatchObject({ notCreated: false })
  await rejection(operation)
  expect(await listOperations(f.db, scope)).toEqual([])
  expect(await observe(scope)).toMatchObject({ notCreated: false })
  await expect(update(scope)).rejects.toMatchObject({ code: 'CLASS_NOT_CREATED' })
  await expect(saveDraft(f.peer, scope, '測試01', {})).rejects.toMatchObject({ code: 'CLASS_NOT_CREATED' })
  await expect(runStorageTransaction(f.peer, ['localLogin', 'classState', 'checkInDrafts'], 'readwrite', tx =>
    deleteDraftInTransaction(tx, scope, '測試草稿01'))).rejects.toMatchObject({ code: 'CLASS_NOT_CREATED' })
  expect(await getDraft(f.db, scope, '測試草稿01')).toEqual({ keep: true })
  expect(await listConfirmedRows(f.db, scope)).toEqual([])
  expect((await readProjectedRows(f.db, scope, projectors)).rows.filter(row => row.entity === 'student')
    .map(row => row.value.name)).toEqual(['1號村民', '2號村民'])
  await list(scope)
  expect(await observe(scope)).toMatchObject({ notCreated: true })
  expect(await listUnavailableLocalClasses(f.db, scope.accountId)).toEqual([])
  await list(scope, [listItem(scope.classId)])
  expect(await observe(scope)).toMatchObject({ notCreated: false, listedOnServer: true })
  await expect(update(scope)).resolves.toHaveLength(1)
})

it('拒絕前發起的缺席不能定案，舊清單也不得反轉新清單已列班', async () => {
  const { scope, operation } = await create()
  const old = deferred()
  const older = deferred()
  const send = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(old.promise)
  const reader = sync(send)
  const firstPending = reader.readClasses(scope.accountId)
  await until(() => send.mock.calls.length === 1)
  const secondPending = reader.readClasses(scope.accountId)
  await until(() => send.mock.calls.length === 2)
  await rejection(operation)
  old.resolve(http({ classes: [] }))
  await secondPending
  expect(await observe(scope)).toMatchObject({ notCreated: false })
  await list(scope, [listItem(scope.classId)])
  older.resolve(http({ classes: [] }))
  await firstPending
  expect(await observe(scope)).toMatchObject({ listedOnServer: true, notCreated: false })
})

it('遺失回應不證明未建成，成立但缺席仍可續寫及選班', async () => {
  const { scope, operation } = await create()
  await submit(operation, { type: 'keep', code: 'RESPONSE_LOST' })
  await list(scope)
  await sync(async () => http({ classes: [{}] })).readClasses(scope.accountId)
  expect(await observe(scope)).toMatchObject({ notCreated: false })
  await expect(update(scope)).resolves.toHaveLength(1)
  await submit(operation, { type: 'remove', receipt: receipt(operation, 'committed', 'OK') })
  await list(scope)
  expect(await observe(scope)).toMatchObject({ notCreated: false })
  expect(await listUnavailableLocalClasses(f.db, scope.accountId)).toEqual([])
})

it('建班原件已消失時，清單缺席保留本機資料並阻止續寫', async () => {
  const { scope, operation } = await create()
  await removeOperation(f.db, scope, operation.op_id)
  await list(scope)
  expect(await observe(scope)).toMatchObject({ notCreated: true })
  await expect(update(scope)).rejects.toMatchObject({ code: 'CLASS_NOT_CREATED' })
})

it('查詢遭拒及提交重用原編號均保留建班證據', async () => {
  const first = await create()
  f.context.transport.send.mockResolvedValueOnce(http({ server_time: new Date().toISOString(),
    results: [{ ...receipt(first.operation, 'rejected', 'SCOPE_FORBIDDEN'), op_type: 'class.create' }] }))
  await lookupOperations(f.context, first.scope, [first.operation.op_id])
  await list(first.scope)
  expect(await observe(first.scope)).toMatchObject({ notCreated: true })
  const second = await create()
  await submit(second.operation, { type: 'start_cancel', code: 'OP_ID_REUSED' })
  await list(second.scope)
  expect(await observe(second.scope)).toMatchObject({ notCreated: true })
})

it('新班交易拒絕接管已存在或有清除記號的目標，也拒絕已結束會話', async () => {
  const previous = await create()
  const login = await getLocalLogin(f.db)
  for (const patch of [{}, { clearedLocally: true }]) {
    await saveClassState(f.db, previous.scope, patch)
    const values = [previous.scope.classId, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    expect(await allocate(login, input, { randomUUID: () => values.shift() })).toMatchObject({ kind: 'storage_error' })
    expect(await listOperations(f.db, previous.scope)).toHaveLength(1)
  }
  await saveLocalLogin(f.db, { ...login, workspaceId: '測試會話02' })
  expect(await allocate(login)).toMatchObject({ kind: 'storage_error', code: 'STALE_LOGIN' })
})

it('入列交易核對同帳確認來源，來源代次不變成新班代次', async () => {
  const login = await getLocalLogin(f.db)
  const classId = '測試來源01'
  const scope = { accountId: login.accountId, classId }
  const values = { ...input, inherit_from_class_id: classId }
  const selection = { ...options, validateClassSource: true }
  await expect(allocate(login, values, selection)).resolves.toMatchObject({ kind: 'source_unavailable' })
  await list(scope, [listItem(classId)])
  const created = await allocate(login, values, selection)
  expect(created).toMatchObject({ kind: 'created', operation: { payload: { inherit_from_class_id: classId } } })
  await list(scope)
  await expect(allocate(login, values, selection)).resolves.toMatchObject({ kind: 'source_unavailable' })
})

it('待送建班暫緩整班讀取且不生成失權標記', async () => {
  const { scope } = await create()
  const send = vi.fn(async () => http({ error: { code: 'CLASS_FORBIDDEN' } }, 403))
  await sync(send).readClass(scope)
  expect(send).not.toHaveBeenCalled()
  expect(await observe(scope)).not.toHaveProperty('accessDenied', true)
})

it('班務等到原建班成立才送，建班回應遺失重送完全相同的操作', async () => {
  const { scope, operation } = await create()
  await update(scope)
  await update(scope)
  await saveDraft(f.db, scope, '測試草稿01', { keep: true })
  f.context.transport.send.mockResolvedValueOnce({ kind: 'lost', reason: 'fetch_failed' })
  f.context.transport.send.mockResolvedValueOnce(http({
    class_seq: 1, server_time: new Date().toISOString(), receipts: [receipt(operation, 'committed', 'OK')],
  }))
  f.start()
  await until(() => f.clock.sleeping())
  expect(f.context.transport.send.mock.calls).toHaveLength(1)
  const [first] = f.context.transport.send.mock.calls
  expect(JSON.parse(first[0].bodyText).ops.map(op => op.op_id)).toEqual([operation.op_id])
  f.clock.advance()
  await until(() => f.context.transport.send.mock.calls.length === 3)
  const [, retry, later] = f.context.transport.send.mock.calls
  expect(retry[0].bodyText).toBe(first[0].bodyText)
  expect(JSON.parse(later[0].bodyText).ops.map(op => op.type)).toEqual(['demo', 'demo'])
  expect(await getDraft(f.db, scope, '測試草稿01')).toEqual({ keep: true })
})

it('建班放棄失權保留原件可重試，確定放棄後仍保留名冊', async () => {
  const { scope, operation } = await create()
  await requestCancellation(f.context, scope, operation.op_id)
  f.context.transport.send
    .mockResolvedValueOnce(http({ error: { code: 'CLASS_FORBIDDEN' } }, 403))
    .mockResolvedValueOnce(http({ server_time: new Date().toISOString(),
      receipt: receipt(operation, 'cancelled', 'OP_CANCELLED') }))
  const sender = f.start()
  await until(async () => (await listOperations(f.db, scope))[0]?.cancelCode === 'CLASS_FORBIDDEN')
  await list(scope)
  expect(await observe(scope)).toMatchObject({ notCreated: true })
  await retryCancellation({ ...f.context, wake: sender.wake }, scope, operation.op_id)
  await until(async () => (await listOperations(f.db, scope)).length === 0)
  expect((await readProjectedRows(f.db, scope, projectors)).rows.filter(row => row.entity === 'student')).toHaveLength(2)
})

it('同名並發各有班級和村民，清除後同名重建隔離舊清單及收據', async () => {
  const login = await getLocalLogin(f.db)
  await saveAccountSetting(f.db, login.accountId, PIN_SETTING, { status: 'unset' })
  const [first, second] = await Promise.all([allocate(login), allocate(login)])
  const scope = { accountId: login.accountId, classId: first.classId, login, clearGeneration: 0 }
  expect(first.classId).not.toBe(second.classId)
  expect(new Set([...first.operation.payload.student_ids, ...second.operation.payload.student_ids]).size).toBe(4)
  const waiting = deferred()
  const send = vi.fn(() => waiting.promise)
  const oldList = sync(send).readClasses(scope.accountId)
  await until(() => send.mock.calls.length === 1)
  const snapshot = await readLocalClassClear(f.db, scope)
  await expect(clearLocalClass(f.db, scope, snapshot)).resolves.toEqual({ kind: 'cleared' })
  const replacement = await allocate(login)
  await submit(first.operation, { type: 'remove', receipt: receipt(first.operation, 'committed', 'OK') })
  waiting.resolve(http({ classes: [listItem(first.classId)] }))
  await oldList
  expect(replacement.classId).not.toBe(first.classId)
  expect(await observe(scope)).toMatchObject({ clearedLocally: true, clearGeneration: 1 })
  expect(await observe(scope)).not.toHaveProperty('classSummary')
  expect(await listOperations(f.db, scope)).toEqual([])
  expect(await listOperations(f.db, { ...scope, classId: second.classId })).toHaveLength(1)
  expect(await listOperations(f.db, { ...scope, classId: replacement.classId })).toHaveLength(1)
  expect(await getLocalLogin(f.db)).toEqual(login)
})
