import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import {
  createOperations, deleteLocalLogin, getClassState, listOperations, openQueueDatabase, runStorageTransaction,
  saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import {
  buildCreateOperation, buildDescribeTargets, buildProjectors, createClass, createOperation,
  definitions, describeTargets, projectors,
} from './index.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const student_id = '測試學生'
const key = { task_id: '測試作業', student_id }
const submission = { entity: 'submission', key }
const account = { entity: 'account', key: { student_id } }
const product = { entity: 'product', key: { product_id: '測試商品' }, rev: 1, value: { price: 2, price_unit: 'fish' } }
const classInput = { name: '測試班', teacher_name: '', alias: '', school_year: '115', student_count: 2 }
const inputs = {
  'class.create': classInput,
  'submission.set_status': { ...key, status: 'missing' },
  'submission.propose': { ...key, proposed_status: 'late' },
  'points.adjust': { student_id, amount: 5 },
  'shop.purchase': { student_id, ...product.key, expect_price_points: 200 },
  'inventory.use': { item_id: '測試物品' },
}
const extraKeys = { 'class.create': ['class_id', 'student_ids'], 'shop.purchase': ['item_id'] }
const uuid = index => '00000000-0000-4000-8000-' + String(index).padStart(12, '0')
const makeUUID = () => {
  let index = 0
  return () => uuid(++index)
}
let db
let otherConnection
let options

beforeEach(async () => {
  const factory = new IDBFactory()
  db = await openQueueDatabase({ factory })
  otherConnection = await openQueueDatabase({ factory })
  await saveLocalLogin(db, { accountId: scope.accountId })
  options = { randomUUID: makeUUID(), now: () => 0, isConnectionReady: () => true }
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  otherConnection.close()
})

const seed = (...rows) => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, rows),
)
const seedSubmission = assignment_active => seed({
  ...submission, rev: 3, value: { status: 'pending', assignment_active },
})
const create = (type, input = inputs[type], connection = db) =>
  createOperation(connection, scope, type, input, options)
const enqueue = async (...args) => {
  const result = await create(...args)
  expect(result.kind).toBe('created')
  return result.operation
}
const setStatus = (status, extra = {}) => enqueue('submission.set_status', { ...key, status, ...extra })
const propose = proposed_status => enqueue('submission.propose', { ...key, proposed_status })
const projected = () => readProjectedRows(db, scope, projectors)

it.each(Object.keys(inputs))('%s 保存允許鍵並省略禁帶的版本條件', async type => {
  await seed(product)
  const operation = await enqueue(type)
  const [stored] = await listOperations(db, { ...scope, classId: operation.classId })
  expect(stored).toEqual(operation)
  expect(stored.type).toBe(type)
  expect(Object.keys(stored.payload).sort()).toEqual([...Object.keys(inputs[type]), ...(extraKeys[type] ?? [])].sort())
  expect(stored.client_time).toBe('1970-01-01T00:00:00.000Z')
  const { bodies } = splitSubmitBatches({ classId: operation.classId, operations: [stored] })
  const sent = JSON.parse(bodies[0]).ops[0]
  if (type === 'submission.set_status') {
    expect(sent.expect).toEqual({ rev: 0 })
  } else {
    expect(stored).not.toHaveProperty('expect')
    expect(sent).not.toHaveProperty('expect')
  }
})

it.each([
  ['已確認', true, { rev: 3 }], ['尚未建立', undefined, { rev: 0 }], ['不參與', false, { rev: 3 }],
])('使用%s繳交的正確版本', async (_label, active, expected) => {
  if (active !== undefined) await seedSubmission(active)
  expect((await setStatus('missing')).expect).toEqual(expected)
})

it('版本條件接到另一個資料庫連線建立的同列操作', async () => {
  const type = 'submission.set_status'
  const first = await enqueue(type, inputs[type], otherConnection)
  expect((await setStatus('late')).expect).toEqual({ after_op: first.op_id })
})

it('學生提議後老師仍使用已確認的繳交版本', async () => {
  await seedSubmission(true)
  await propose('missing')
  expect((await setStatus('on_time')).expect).toEqual({ rev: 3 })
})

it('改提議與收回分別新增紀錄並保留第一筆內容和狀態', async () => {
  const first = await propose('missing')
  await propose('late')
  await propose('pending')
  const queued = await listOperations(db, scope)
  expect(queued).toHaveLength(3)
  expect(queued[0]).toEqual(first)
  expect(queued.map(row => row.payload.proposed_status)).toEqual(['missing', 'late', 'pending'])
  expect(new Set(queued.map(row => row.op_id)).size).toBe(3)
  expect(queued.map(row => row.client_seq)).toEqual([1, 2, 3])
  expect(queued.every(row => row.batch_id === null)).toBe(true)
})

it('只在輸入為 true 時保存防止覆蓋提議的旗標', async () => {
  expect((await setStatus('on_time', { only_if_no_proposal: true })).payload).toMatchObject({
    only_if_no_proposal: true,
  })
  expect((await setStatus('on_time', { only_if_no_proposal: false })).payload).not.toHaveProperty('only_if_no_proposal')
  expect((await setStatus('on_time')).payload).not.toHaveProperty('only_if_no_proposal')
})

it.each([
  ['零', { amount: 0 }, 'amount'], ['小數', { amount: 1.5 }, 'amount'],
  ['超出上限', { amount: -100001 }, 'amount'], ['理由過長', { reason: '甲'.repeat(101) }, 'reason'],
])('拒絕%s的手動加扣分', async (_label, patch, field) => {
  expect(await create('points.adjust', { ...inputs['points.adjust'], ...patch })).toMatchObject({
    kind: 'invalid_input', field,
  })
  expect(await listOperations(db, scope)).toEqual([])
})

it('空白加扣分理由省略', async () => {
  expect((await enqueue('points.adjust', { student_id, amount: 1, reason: '  \t' })).payload)
    .not.toHaveProperty('reason')
})

it.each([
  ['submission.set_status', { ...key, status: 'unknown' }, 'status'],
  ['submission.set_status', { ...key, status: 'on_time', only_if_no_proposal: 'true' }, 'only_if_no_proposal'],
  ['submission.propose', { ...key, proposed_status: 'leave' }, 'proposed_status'],
  ['submission.propose', { ...key, student_id: '', proposed_status: 'late' }, 'student_id'],
  ['shop.purchase', { student_id, ...product.key, expect_price_points: -1 }, 'expect_price_points'],
  ['inventory.use', { item_id: '' }, 'item_id'],
])('%s 拒絕不合法的必要欄位或選項 %#', async (type, input, field) => {
  expect(await create(type, input)).toMatchObject({ kind: 'invalid_input', field })
  expect(await listOperations(db, scope)).toEqual([])
})

it('連續兩次點收保留已確認版本並使用最後一筆預估', async () => {
  await seedSubmission(false)
  const first = await setStatus('missing')
  const second = await setStatus('late')
  expect((await projected()).rows.find(row => row.entity === 'submission')).toMatchObject({
    ...submission, rev: 3, value: { status: 'late', assignment_active: true },
    pendingOperations: [first, second].map(({ op_id }) => ({ op_id, status: 'queued' })),
  })
})

it('手動加扣分按順序累加餘額與累計所得', async () => {
  await seed({ ...account, rev: 1, value: { balance: 10, total_earned: 20 } })
  await enqueue('points.adjust')
  await enqueue('points.adjust', { student_id, amount: -3 })
  expect((await projected()).rows).toMatchObject([{ ...account, value: { balance: 12, total_earned: 22 } }])
})

it('找不到帳戶時將手動加扣分列為未預估', async () => {
  const { op_id } = await enqueue('points.adjust')
  expect(await projected()).toEqual({ rows: [], unprojectedOperations: [{ op_id, status: 'queued' }] })
})

it('提議、收回與老師實際改動依序更新預估提議列', async () => {
  await seedSubmission(true)
  const proposal = async () => (await projected()).rows.find(row => row.entity === 'submission_proposal')
  const first = await propose('missing')
  expect(await proposal()).toMatchObject({ key, value: { proposed_status: 'missing', op_id: first.op_id } })
  const withdrawn = await propose('pending')
  expect(await proposal()).toMatchObject({ value: { proposed_status: null, op_id: withdrawn.op_id } })
  const second = await propose('late')
  await setStatus('pending')
  expect(await proposal()).toMatchObject({ value: { proposed_status: 'late', op_id: second.op_id } })
  await setStatus('on_time')
  expect(await proposal()).toMatchObject({ value: { proposed_status: null, op_id: null } })
})

it.each([0, 100])('可以建立 %i 位學生並保存建班編號', async student_count => {
  const input = { ...classInput, student_count, inherit_from_class_id: '來源班' }
  const result = await createClass(db, scope, input, options)
  expect(result.kind).toBe('created')
  const { classId, studentIds, operation } = result
  expect(operation.classId).toBe(classId)
  expect(operation.payload).toEqual({ ...input, class_id: classId, student_ids: studentIds })
  expect(studentIds).toHaveLength(student_count)
  expect(new Set([classId, ...studentIds]).size).toBe(student_count + 1)
  for (const id of [classId, ...studentIds]) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(await getClassState(db, { ...scope, classId })).toMatchObject({ createOpId: operation.op_id })
})

it.each([
  [{ student_count: 101 }, 'student_count'], [{ name: '  ' }, 'name'],
  [{ name: '甲'.repeat(101) }, 'name'], [{ alias: '甲'.repeat(101) }, 'alias'],
  [{ teacher_name: '甲'.repeat(101) }, 'teacher_name'], [{ school_year: '甲'.repeat(21) }, 'school_year'],
])('建班拒絕超界欄位 %#', async (patch, field) => {
  expect(await create('class.create', { ...classInput, ...patch })).toMatchObject({ kind: 'invalid_input', field })
  expect(await listOperations(db, { ...scope, classId: uuid(1) })).toEqual([])
})

it.each(['put', 'add'])('資料庫 %s 失敗時回滾兩項建班寫入與排序號', async method => {
  const original = IDBObjectStore.prototype[method]
  const spy = vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (row, ...args) {
    if (row.createOpId || row.type === 'class.create') {
      throw new DOMException('測試建班寫入失敗', 'QuotaExceededError')
    }
    return original.call(this, row, ...args)
  })
  expect(await create('class.create')).toMatchObject({ kind: 'storage_error' })
  spy.mockRestore()
  const newScope = { ...scope, classId: uuid(1) }
  expect(await listOperations(db, newScope)).toEqual([])
  expect(await getClassState(db, newScope)).not.toHaveProperty('createOpId')
  const replay = await createClass(db, scope, classInput, { ...options, randomUUID: makeUUID() })
  expect(replay.operation.client_seq).toBe(1)
})

it('建班預估只產生班級、學生與帳戶', async () => {
  const { classId, studentIds } = await createClass(db, scope, classInput, options)
  const { rows } = await readProjectedRows(db, { ...scope, classId }, projectors)
  expect(rows.map(row => row.entity).sort()).toEqual(['account', 'account', 'class', 'student', 'student'])
  expect(rows.find(row => row.entity === 'class')).toMatchObject({
    key: { class_id: classId },
    value: { name: classInput.name, teacher_name: '', alias: '', school_year: '115', status: 'active', cutover_date: null },
  })
  studentIds.forEach((id, index) => {
    expect(rows.find(row => row.entity === 'student' && row.key.student_id === id)).toMatchObject({
      value: { seat_number: index + 1, name: (index + 1) + '號村民', group_key: null, enrollment_status: 'enrolled' },
    })
    expect(rows.find(row => row.entity === 'account' && row.key.student_id === id)).toMatchObject({
      value: { balance: 0, total_earned: 0 },
    })
  })
})

it.each(Object.keys(inputs))('%s 沒有本機登入時不得寫入', async type => {
  await deleteLocalLogin(db)
  expect(await create(type)).toMatchObject({ kind: 'storage_error', code: 'LOGIN_REQUIRED' })
  for (const classId of [scope.classId, uuid(1)]) {
    expect(await listOperations(db, { ...scope, classId })).toEqual([])
    expect(await getClassState(db, { ...scope, classId })).not.toHaveProperty('createOpId')
  }
})

it('由存放層擋下沒有建成與登入帳號不同的寫入', async () => {
  await saveClassState(db, scope, { notCreated: true })
  expect(await create('points.adjust')).toMatchObject({ kind: 'storage_error', code: 'CLASS_NOT_CREATED' })
  await saveLocalLogin(db, { accountId: '另一個測試帳號' })
  expect(await create('points.adjust')).toMatchObject({ kind: 'storage_error', code: 'ACCOUNT_MISMATCH' })
  expect(await listOperations(db, scope)).toEqual([])
})

const extraDefinition = {
  type: 'test.extra',
  prepare: input => ({ payload: input }),
  project: () => [],
  describeTargets: () => ({ targets: [account] }),
  requiresConnection: false,
}

it('委由分批函式試算並拒絕超大的內容', async () => {
  const createExtra = buildCreateOperation([extraDefinition])
  expect(await createExtra(db, scope, extraDefinition.type, { long: '測'.repeat(25000) }, options))
    .toMatchObject({ kind: 'payload_too_large' })
  expect(await listOperations(db, scope)).toEqual([])
})

it('各操作描述相符且未知種類回空目標', async () => {
  for (const [type, payload] of Object.entries(inputs)) {
    const expected = {
      'submission.set_status': { expectTarget: submission, targets: [submission], subject: submission },
      'submission.propose': { targets: [], subject: submission },
    }[type] ?? { targets: [] }
    expect(describeTargets({ type, payload })).toEqual(expected)
  }
  expect(describeTargets({ type: 'toString' })).toEqual({ targets: [] })
  expect(await create('toString')).toMatchObject({ kind: 'unknown_type' })
})

it('三個彙整函式可加入額外定義', async () => {
  const extended = [...definitions, extraDefinition]
  const extraOperation = { type: extraDefinition.type, payload: { 測試: 1 } }
  expect(Object.keys(projectors)).toEqual(expect.arrayContaining(Object.keys(inputs)))
  expect(buildProjectors(extended)[extraDefinition.type]).toBe(extraDefinition.project)
  expect(buildDescribeTargets(extended)(extraOperation)).toEqual({ targets: [account] })
  expect(await buildCreateOperation(extended)(db, scope, extraDefinition.type, extraOperation.payload, options))
    .toMatchObject({ kind: 'created', operation: extraOperation })
})

const classEdit = (class_id) => ['class.update_info', { entity: 'class', key: { class_id } }]
const seatingEdit = (class_id) => ['seating.save', { entity: 'seating', key: { class_id } }]
const followUpEdits = [
  classEdit,
  (_classId, student_id) => ['student.update_profile', { entity: 'student', key: { student_id } }],
  seatingEdit,
  ...['currency', 'ruleCategories', 'shopMeta', 'taskTypes'].map(key =>
    () => ['setting.set', { entity: 'setting', key: { key } }],
  ),
  () => ['rule.save', { entity: 'rule', key: { rule_id: '1524038d-f35c-5bc6-821a-b10c81a43099' } }],
  () => ['rule.retire', { entity: 'rule', key: { rule_id: 'd12f2948-9da0-56bd-9c0e-7fc0a1ff0c02' } }],
  () => ['job.save', { entity: 'job', key: { job_id: 'f04eb5ba-20fb-5d7c-b2ec-45c7d738a253' } }],
  () => ['product.retire', { entity: 'product', key: { product_id: 'f6616562-6fb6-56cf-b37c-675029f591fe' } }],
]

it.each(followUpEdits.map(describe => describe(uuid(1), uuid(2))))(
  '建班未結清時 %s 接續建班版本 %j', async (type, target) => {
    const { classId, operation } = await createClass(db, scope, classInput, options)
    expect(classId).toBe(uuid(1))
    const [edit] = await createOperations(otherConnection, { ...scope, classId }, [
      { type, payload: target.key, expect: 'auto', expectTarget: target, targets: [target] },
    ], options)
    expect(edit.expect).toEqual({ after_op: operation.op_id })
  },
)

it('承接來源班時仍宣告事件規則，但不宣告空白建班專用的預設資源', async () => {
  const { operation } = await createClass(db, scope, { ...classInput, inherit_from_class_id: '來源班' }, options)
  const { targets } = await describeTargets(operation)
  const resources = targets.filter(({ entity }) => ['rule', 'job', 'product'].includes(entity))
  expect(resources.map(({ key }) => key.rule_id).sort()).toEqual([
    '1524038d-f35c-5bc6-821a-b10c81a43099',
    '458c05c9-a05f-5995-8d69-b6a19cb79c8c',
    'ff7a03d7-3b96-5dd6-826c-9b147865f0a9',
  ])
})

it('不參與時就算狀態相同，重新點收仍清除提議', async () => {
  await seedSubmission(false)
  await propose('late')
  await setStatus('pending')
  expect((await projected()).rows.find(row => row.entity === 'submission_proposal').value)
    .toEqual({ proposed_status: null, op_id: null })
})

it.each([
  ['空選項', null, TypeError],
  ['無效時鐘', { now: () => NaN }, RangeError],
])('%s 的程式錯誤原樣拋出', async (_label, patch, errorType) => {
  const suppliedOptions = patch === null ? null : { ...options, ...patch }
  await expect(createOperation(db, scope, 'points.adjust', inputs['points.adjust'], suppliedOptions))
    .rejects.toBeInstanceOf(errorType)
  expect(await listOperations(db, scope)).toEqual([])
})

it.each([
  ['prepare', new TypeError('測試輸入準備錯誤')],
  ['describeTargets', new ReferenceError('測試列描述錯誤')],
  ['afterSaveInTransaction', new Error('測試寫入後的程式錯誤')],
  ['prepare', null],
  ['afterSaveInTransaction', '測試拋出字串'],
])('保留 %s 拋出的原始值 %#', async (phase, error) => {
  const definition = { ...extraDefinition, [phase]: () => { throw error } }
  await expect(buildCreateOperation([definition])(db, scope, definition.type, {}, options)).rejects.toBe(error)
  expect(await listOperations(db, scope)).toEqual([])
})

it('資料庫違反唯一鍵時保留 IndexedDB 錯誤', async () => {
  await enqueue('points.adjust')
  const result = await createOperation(db, scope, 'points.adjust', inputs['points.adjust'], {
    ...options, randomUUID: makeUUID(),
  })
  expect(result).toMatchObject({ kind: 'storage_error', error: { name: 'ConstraintError' } })
  expect(result.error).toBeInstanceOf(DOMException)
  expect(await listOperations(db, scope)).toHaveLength(1)
})

it('班名長度用 Unicode 碼位計算', async () => {
  expect(await create('class.create', { ...classInput, name: '🐈'.repeat(100) })).toMatchObject({ kind: 'created' })
  expect(await create('class.create', { ...classInput, name: '🐈'.repeat(101) }))
    .toMatchObject({ kind: 'invalid_input', field: 'name' })
})

it.each(['\0', '\uD800', '\uDC00'])('拒絕無法儲存為 JSONB 的文字 %#', async invalid => {
  expect(await create('class.create', { ...classInput, name: '班' + invalid }))
    .toMatchObject({ kind: 'invalid_input', field: 'name' })
  expect(await create('inventory.use', { item_id: '物品' + invalid }))
    .toMatchObject({ kind: 'invalid_input', field: 'item_id' })
})

it.each([
  ['class', { class_id: uuid(1) }, { name: '已確認班級' }],
  ['student', { student_id: uuid(2) }, { name: '已確認學生' }],
  ['account', { student_id: uuid(2) }, { balance: 9 }],
])('建班預估保留已確認的 %s', async (entity, rowKey, value) => {
  const { classId } = await createClass(db, scope, classInput, options)
  const newScope = { ...scope, classId }
  await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
    applyReadRowsInTransaction(tx, newScope, [{ entity, key: rowKey, rev: 1, value }]),
  )
  const { rows } = await readProjectedRows(db, newScope, projectors)
  expect(rows.find(row => row.entity === entity && JSON.stringify(row.key) === JSON.stringify(rowKey)))
    .toMatchObject({ value, pendingOperations: [] })
})
