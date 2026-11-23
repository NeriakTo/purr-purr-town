import { afterEach, beforeEach, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import {
  deleteLocalLogin, listOperations, openQueueDatabase, runStorageTransaction, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { createOperation, describeTargets, projectors } from './index.js'
import { defaultTaskAssigneeIds } from './task.definitions.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const uuid = index => '00000000-0000-4000-8000-' + String(index).padStart(12, '0')
const task_id = uuid(1)
const task = { entity: 'task', key: { task_id } }
const submission = student_id => ({ entity: 'submission', key: { task_id, student_id } })
const createInput = {
  title: 'ABC 練習', task_type: '測試類型', published_on: '2026-02-01', due_on: '2026-08-15',
  assignee_ids: ['學生乙', '學生甲'],
}
const inputs = {
  'task.create': createInput,
  'task.update': { task_id, title: '新的標題', task_type: '新類型', page_text: '第 3 頁', due_on: '2026-08-31' },
  'task.void': { task_id, reverse_effects: false },
  'task.restore': { task_id },
}
const taskValue = {
  title: createInput.title, task_type: createInput.task_type, page_text: '第 1 頁',
  published_on: createInput.published_on, due_on: createInput.due_on, semester: '114-2', voided: false,
}
const taskTypes = Object.keys(inputs)
const versionedTypes = taskTypes.filter(type => type !== 'task.create')

let db
let options

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId })
  let id = 0
  options = { randomUUID: () => uuid(++id), now: () => 0, isConnectionReady: () => false }
})

afterEach(() => db.close())

const queued = () => listOperations(db, scope)
const create = (type, input = inputs[type]) => createOperation(db, scope, type, input, options)
const seed = (...rows) => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, rows),
)
const projected = () => readProjectedRows(db, scope, projectors)
const student = (student_id, value = {}) => ({
  entity: 'student', key: { student_id }, rev: 1,
  value: { seat_number: 1, enrollment_status: 'enrolled', exempt_rules: [], ...value },
})
const marker = ({ op_id, status }) => ({ op_id, status })

async function enqueue(...args) {
  const result = await create(...args)
  expect(result.kind).toBe('created')
  return result.operation
}

async function expectInvalid(type, input, field) {
  const before = await queued()
  expect(await create(type, input)).toMatchObject({ kind: 'invalid_input', field, message: expect.stringMatching(/\S/) })
  expect(await queued()).toEqual(before)
}

it.each(taskTypes)('%s 只保存允許的欄位', async type => {
  const operation = await enqueue(type, { ...inputs[type], 額外欄位: true })
  const [stored] = await queued()
  expect(stored).toEqual(operation)
  expect(stored.type).toBe(type)
  expect(stored.payload).toEqual({ task_id, ...inputs[type] })
})

it('建立作業時清單與送出本文皆省略版本條件', async () => {
  await enqueue('task.create')
  const [operation] = await queued()
  expect(operation).not.toHaveProperty('expect')
  const { bodies } = splitSubmitBatches({ classId: scope.classId, operations: [operation] })
  expect(JSON.parse(bodies[0]).ops[0]).not.toHaveProperty('expect')
})

it('建立作業使用產生的小寫第四版編號並保留指派順序', async () => {
  const operation = await enqueue('task.create', { ...createInput, task_id: '呼叫端填入的編號' })
  expect(operation.payload.task_id).toBe(task_id)
  expect(operation.payload.task_id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  expect((await queued())[0].payload.assignee_ids).toEqual(createInput.assignee_ids)
  options.randomUUID = () => '無效編號'
  await expectInvalid('task.create', createInput, 'task_id')
})

it.each([
  ['未帶名單', undefined], ['空名單', []], ['重複學生', ['學生甲', '學生甲']],
  ['空字串', ['']], ['非陣列', '學生甲'], ['非字串', [1]], ['稀疏陣列', Array(1)],
])('建立作業拒絕%s', async (_label, assignee_ids) => {
  await expectInvalid('task.create', { ...createInput, assignee_ids }, 'assignee_ids')
})

it.each([
  ['published_on', '2026-02-30'], ['published_on', '0000-01-01'], ['due_on', '2026-02-1'],
  ['due_on', '2025-02-29'], ['due_on', '2026-01-01\n'], ['title', ''], ['task_type', 1],
  ['page_text', 3], ['page_text', '\0'], ['title', '\uD800'],
])('建立作業拒絕不合法的 %s（%j）', async (field, value) => {
  await expectInvalid('task.create', { ...createInput, [field]: value }, field)
})

it('建立作業接受閏日、空頁碼與可儲存的長文字', async () => {
  const title = '練習'.repeat(300)
  const operation = await enqueue('task.create', { ...createInput, title, due_on: '2028-02-29', page_text: '' })
  expect(operation.payload).toMatchObject({ title, due_on: '2028-02-29', page_text: '' })
})

it('建立作業的過大內容交由分批試算拒絕', async () => {
  expect(await create('task.create', { ...createInput, title: '題'.repeat(25000) }))
    .toEqual({ kind: 'payload_too_large' })
  expect(await queued()).toEqual([])
})

it('離線建立後立即點收，兩位指派學生的版本都接續建立操作', async () => {
  const first = await enqueue('task.create')
  for (const student_id of createInput.assignee_ids) {
    const operation = await enqueue('submission.set_status', { task_id, student_id, status: 'on_time' })
    expect(operation.expect).toEqual({ after_op: first.op_id })
  }
})

it('名單以外的學生點收使用版本零', async () => {
  await enqueue('task.create')
  const operation = await enqueue('submission.set_status', { task_id, student_id: '學生丙', status: 'on_time' })
  expect(operation.expect).toEqual({ rev: 0 })
})

it.each(versionedTypes)('%s 使用已確認的作業版本', async type => {
  await seed({ ...task, rev: 2, value: taskValue })
  expect((await enqueue(type)).expect).toEqual({ rev: 2 })
})

it.each(versionedTypes)('%s 接續未結清的建立作業', async type => {
  const first = await enqueue('task.create')
  expect((await enqueue(type)).expect).toEqual({ after_op: first.op_id })
})

it('作廢接續同份作業的修改，點收仍使用原繳交版本', async () => {
  await seed({ ...task, rev: 2, value: taskValue }, {
    ...submission('學生甲'), rev: 3, value: { status: 'pending', assignment_active: true },
  })
  const update = await enqueue('task.update')
  const voided = await enqueue('task.void')
  expect(voided.expect).toEqual({ after_op: update.op_id })
  const restored = await enqueue('task.restore')
  expect(restored.expect).toEqual({ after_op: voided.op_id })
  const checkIn = await enqueue('submission.set_status', { task_id, student_id: '學生甲', status: 'on_time' })
  expect(checkIn.expect).toEqual({ rev: 3 })
})

it('修改只保存有給的欄位，並保留清除頁碼的空值與匯入編號', async () => {
  const legacyId = 'a'.repeat(64)
  const operation = await enqueue('task.update', { task_id: legacyId, title: undefined, page_text: null })
  expect(operation.payload).toEqual({ task_id: legacyId, page_text: null })
})

it('修改沒有給可更新欄位時拒絕入列', async () => {
  await expectInvalid('task.update', { task_id, published_on: '2026-02-01' }, 'payload')
})

it.each([
  ['title', ''], ['task_type', null], ['page_text', 3], ['due_on', '2026-04-31'],
])('修改驗證有給的 %s', async (field, value) => {
  await expectInvalid('task.update', { task_id, [field]: value }, field)
})

it.each(versionedTypes)('%s 拒絕空作業編號', async type => {
  await expectInvalid(type, { ...inputs[type], task_id: '' }, 'task_id')
})

it.each(['true', undefined])('作廢拒絕非布林沖回旗標（%j）', async reverse_effects => {
  await expectInvalid('task.void', { task_id, reverse_effects }, 'reverse_effects')
})

it.each([true, false])('作廢保存沖回旗標 %s', async reverse_effects => {
  expect((await enqueue('task.void', { task_id, reverse_effects })).payload)
    .toEqual({ task_id, reverse_effects })
})

it.each([
  ['2026-01-15', '114-1'], ['2026-02-01', '114-2'], ['2026-07-31', '114-2'], ['2026-08-01', '115-1'],
])('發布日 %s 預估學期 %s 與指派名單的繳交', async (published_on, semester) => {
  await seed(student('學生甲'), student('學生乙'), student('學生丙'))
  const operation = await enqueue('task.create', { ...createInput, published_on })
  const { rows, unprojectedOperations } = await projected()
  expect(unprojectedOperations).toEqual([])
  expect(rows.filter(row => row.entity === 'task')).toEqual([
    expect.objectContaining({
      ...task, rev: null, pendingOperations: [marker(operation)],
      value: { ...taskValue, page_text: null, published_on, semester },
    }),
  ])
  const submissions = rows.filter(row => row.entity === 'submission')
  expect(submissions).toHaveLength(2)
  for (const student_id of createInput.assignee_ids) {
    expect(submissions).toContainEqual(expect.objectContaining({
      ...submission(student_id), rev: null, pendingOperations: [marker(operation)],
      value: { status: 'pending', assignment_active: true },
    }))
  }
})

it('預估免交同時比對類型與非空關鍵字，標題比對忽略大小寫', async () => {
  const taskType = createInput.task_type
  await seed(
    student('學生甲', { exempt_rules: [{ keyword: '不符合', taskType }, { keyword: 'AbC', taskType }] }),
    student('學生乙', { exempt_rules: [{ keyword: 'ABC', taskType: '其他類型' }] }),
    student('學生丙', { exempt_rules: [{ keyword: '', taskType }] }),
    student('學生丁', { exempt_rules: [{ keyword: '不符合', taskType }] }),
  )
  await enqueue('task.create', { ...createInput, assignee_ids: ['學生甲', '學生乙', '學生丙', '學生丁', '學生戊'] })
  const { rows } = await projected()
  const statuses = rows.filter(row => row.entity === 'submission').map(row => [row.key.student_id, row.value.status])
  expect(Object.fromEntries(statuses)).toEqual({
    學生甲: 'exempt', 學生乙: 'pending', 學生丙: 'pending', 學生丁: 'pending', 學生戊: 'pending',
  })
})

it('建立作業的預估保留已讀到的作業和繳交', async () => {
  const known = [
    { ...task, rev: 2, value: { ...taskValue, voided: true } },
    { ...submission('學生甲'), rev: 3, value: { status: 'late', assignment_active: true } },
  ]
  await seed(...known)
  const operation = await enqueue('task.create', { ...createInput, page_text: '另一頁' })
  const { rows } = await projected()
  for (const row of known) {
    expect(rows).toContainEqual(expect.objectContaining({ ...row, pendingOperations: [] }))
  }
  expect(rows).toContainEqual(expect.objectContaining({ ...submission('學生乙'), pendingOperations: [marker(operation)] }))
})

it('建立作業預估保留指定的頁碼', async () => {
  await enqueue('task.create', { ...createInput, page_text: '第 8 頁' })
  expect((await projected()).rows).toContainEqual(expect.objectContaining({
    ...task, value: { ...taskValue, page_text: '第 8 頁' },
  }))
})

it.each([
  ['task.update', { task_id, title: '改標題', page_text: null }, false, { title: '改標題', page_text: null }],
  ['task.void', { task_id, reverse_effects: true }, false, { voided: true }],
  ['task.restore', { task_id }, true, { voided: false }],
])('%s 只預估作業列，保留帳戶和繳交', async (type, input, voided, patch) => {
  const value = { ...taskValue, voided }
  const unchanged = [
    { entity: 'account', key: { student_id: '學生甲' }, rev: 3, value: { balance: 10, total_earned: 15 } },
    { ...submission('學生甲'), rev: 2, value: { assignment_active: true, status: 'missing' } },
  ]
  await seed({ ...task, rev: 2, value }, ...unchanged)
  const operation = await enqueue(type, input)
  const { rows, unprojectedOperations } = await projected()
  expect(unprojectedOperations).toEqual([])
  expect(rows).toHaveLength(3)
  expect(rows).toContainEqual(expect.objectContaining({
    ...task, rev: 2, value: { ...value, ...patch }, pendingOperations: [marker(operation)],
  }))
  for (const row of unchanged) {
    expect(rows).toContainEqual(expect.objectContaining({ ...row, pendingOperations: [] }))
  }
})

it.each(versionedTypes)('%s 若找不到作業就列為未預估', async type => {
  const operation = await enqueue(type)
  expect(await projected()).toEqual({ rows: [], unprojectedOperations: [marker(operation)] })
})

it.each(taskTypes)('%s 只用內容就能描述目標', type => {
  const operation = { type, payload: { task_id, ...inputs[type] } }
  const expected = type === 'task.create'
    ? { subject: task, targets: [task, ...createInput.assignee_ids.map(submission)] }
    : { subject: task, expectTarget: task, targets: [task] }
  expect(describeTargets(operation)).toEqual(expected)
})

it('預設名單只收在學學生並依座號及編號排序，無座號排最後', () => {
  const rows = Object.freeze([
    student('c', { seat_number: 2 }), student('b'), student('a'),
    student('z', { seat_number: null }),
    ...['home_study', 'transferred', 'archived'].map(status => student(status, { enrollment_status: status })),
  ])
  expect(defaultTaskAssigneeIds(rows)).toEqual(['a', 'b', 'c', 'z'])
  expect(defaultTaskAssigneeIds(rows.slice(-3))).toEqual([])
})

it.each(taskTypes)('%s 沒有登入紀錄或班級未建成時拒絕入列', async type => {
  await deleteLocalLogin(db)
  expect(await create(type)).toMatchObject({ kind: 'storage_error', code: 'LOGIN_REQUIRED' })
  expect(await queued()).toEqual([])
  await saveLocalLogin(db, { accountId: scope.accountId })
  await saveClassState(db, scope, { notCreated: true })
  expect(await create(type)).toMatchObject({ kind: 'storage_error', code: 'CLASS_NOT_CREATED' })
  expect(await queued()).toEqual([])
})
