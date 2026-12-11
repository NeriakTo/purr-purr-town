import { afterEach, beforeEach, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import {
  deleteLocalLogin, listOperations, openQueueDatabase, runStorageTransaction, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import { createClass, createOperation, describeTargets, projectors } from './index.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const classTarget = { entity: 'class', key: { class_id: scope.classId } }
const studentTarget = student_id => ({ entity: 'student', key: { student_id } })
const student = studentTarget('測試學生')
const info = { name: '測試新班名', alias: '測試別名', teacher_name: '測試導師', school_year: '115' }
const rules = [{ keyword: '測試關鍵字', taskType: '測試類型' }]
const updateInfo = 'class.update_info'
const setStatus = 'class.set_status'
const add = 'student.add'
const profile = 'student.update_profile'
const enrollment = 'student.set_enrollment'
const exemptions = 'student.set_exempt_rules'
const inputs = {
  [updateInfo]: { ...classTarget.key, ...info },
  [setStatus]: { ...classTarget.key, status: 'archived' },
  [add]: { name: '測試村民', seat_number: 5 },
  [profile]: { ...student.key, name: '測試新姓名', seat_number: 8, avatar: '測試頭像' },
  [enrollment]: { ...student.key, enrollment_status: 'home_study' },
  [exemptions]: { ...student.key, rules },
}
const payloadKeys = {
  [updateInfo]: ['name', 'alias', 'teacher_name', 'school_year'],
  [setStatus]: ['status'],
  [add]: ['student_id', 'seat_number', 'name'],
  [profile]: ['student_id', 'name', 'seat_number', 'avatar'],
  [enrollment]: ['student_id', 'enrollment_status'],
  [exemptions]: ['student_id', 'rules'],
}
const classRow = {
  ...classTarget, rev: 2,
  value: { name: '測試舊班名', alias: '', teacher_name: '', school_year: '114', status: 'active', cutover_date: null },
}
const studentRow = (student_id, patch = {}) => ({
  ...studentTarget(student_id), rev: 3,
  value: {
    name: '測試舊姓名', seat_number: 5, avatar: '測試舊頭像', group_key: null,
    enrollment_status: 'enrolled', exempt_rules: [], ...patch,
  },
})
const uuid = index => '00000000-0000-4000-8000-' + String(index).padStart(12, '0')
let db
let otherConnection
let options

beforeEach(async () => {
  const factory = new IDBFactory()
  db = await openQueueDatabase({ factory })
  otherConnection = await openQueueDatabase({ factory })
  await saveLocalLogin(db, { accountId: scope.accountId })
  let next = 0
  options = { randomUUID: () => uuid(++next), now: () => 0, isConnectionReady: () => false }
})

afterEach(() => {
  db.close()
  otherConnection.close()
})

const seed = (...rows) => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, rows))
const create = (type, input = inputs[type], context = scope, connection = db) =>
  createOperation(connection, context, type, input, options)
const enqueue = async (...args) => {
  const result = await create(...args)
  expect(result.kind).toBe('created')
  return result.operation
}
const unsetClassId = { classId: '另一個測試班級', accountId: scope.accountId }
const newClass = () => createClass(db, scope, { ...info, student_count: 3 }, options)
const projected = () => readProjectedRows(db, scope, projectors)
const marker = ({ op_id, status }) => ({ op_id, status })

it.each(Object.keys(inputs))('%s 保存正確種類及內容鍵', async type => {
  const operation = await enqueue(type)
  const [stored] = await listOperations(db, scope)
  expect(stored).toEqual(operation)
  expect(stored.type).toBe(type)
  expect(Object.keys(stored.payload).sort()).toEqual([...payloadKeys[type]].sort())
})

it('新增村民使用小寫第四版 UUID 且保存與送出皆省略版本條件', async () => {
  const operation = await enqueue(add, { ...inputs[add], student_id: '呼叫端提供的測試編號' })
  const [stored] = await listOperations(db, scope)
  expect(operation.payload.student_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(stored).not.toHaveProperty('expect')
  const { bodies } = splitSubmitBatches({ classId: scope.classId, operations: [stored] })
  expect(JSON.parse(bodies[0]).ops[0]).not.toHaveProperty('expect')
})

it.each([updateInfo, setStatus])('%s 使用建立範圍班級的已確認版本與保存範圍', async type => {
  await seed(classRow)
  const operation = await enqueue(type, inputs[type])
  expect(operation).toMatchObject({ classId: scope.classId, expect: { rev: 2 } })
  expect(operation.payload).not.toHaveProperty('class_id')
  expect(await listOperations(db, scope)).toEqual([operation])
})

// 96-A 裁定（T-608/105 號 A3）：非建班操作以建立範圍的班級為準，輸入班級不同一律 class_mismatch
it.each([updateInfo, setStatus])('%s 輸入班級與建立範圍不同時回 class_mismatch，兩個範圍都不保存', async type => {
  await seed(classRow)
  expect(await create(type, inputs[type], unsetClassId)).toMatchObject({ kind: 'class_mismatch' })
  expect(await listOperations(db, scope)).toEqual([])
  expect(await listOperations(db, unsetClassId)).toEqual([])
})

it.each([updateInfo, setStatus])('%s 缺班級編號時拒絕建立', async type => {
  const { class_id: _classId, ...input } = inputs[type]
  expect(await create(type, input)).toMatchObject({ kind: 'invalid_input', field: 'class_id' })
  expect(await listOperations(db, scope)).toEqual([])
})

it.each([false, true])('封存接續改班級資訊的版本（前一筆用另一個連線：%s）', async separate => {
  await seed(classRow)
  const first = await enqueue(updateInfo, inputs[updateInfo], scope, separate ? otherConnection : db)
  expect((await enqueue(setStatus)).expect).toEqual({ after_op: first.op_id })
})

it('離線建班後改班級資訊及學生資料皆接續建班版本', async () => {
  const { classId, studentIds, operation } = await newClass()
  const classEdit = await enqueue(updateInfo, { class_id: classId, ...info }, { ...scope, classId })
  const studentEdit = await enqueue(profile, { student_id: studentIds[0], name: '測試新姓名' }, { ...scope, classId })
  expect(classEdit.expect).toEqual({ after_op: operation.op_id })
  expect(studentEdit.expect).toEqual({ after_op: operation.op_id })
})

it('同一學生的設定操作接續版本，其他學生各自比對版本', async () => {
  const other = '另一位測試學生'
  await seed(studentRow(student.key.student_id), studentRow(other, { seat_number: 9 }))
  const first = await enqueue(profile)
  const second = await enqueue(enrollment)
  const third = await enqueue(exemptions)
  const unrelated = await enqueue(exemptions, { student_id: other, rules })
  expect(first.expect).toEqual({ rev: 3 })
  expect(second.expect).toEqual({ after_op: first.op_id })
  expect(third.expect).toEqual({ after_op: second.op_id })
  expect(unrelated.expect).toEqual({ rev: 3 })
})

it('改村民資料接續尚未結清的新增村民版本', async () => {
  const first = await enqueue(add)
  const edit = await enqueue(profile, { student_id: first.payload.student_id, name: '測試新姓名' })
  expect(edit.expect).toEqual({ after_op: first.op_id })
})

it.each([
  ['空班名', updateInfo, { name: '' }, 'name'],
  ['全空白班名', updateInfo, { name: '　 ' }, 'name'],
  ['過長班名', updateInfo, { name: '甲'.repeat(101) }, 'name'],
  ['過長學年', updateInfo, { school_year: '甲'.repeat(21) }, 'school_year'],
  ['過長別名', updateInfo, { alias: '甲'.repeat(101) }, 'alias'],
  ['缺少教師名稱', updateInfo, { teacher_name: undefined }, 'teacher_name'],
  ['無效班級狀態', setStatus, { status: '測試狀態' }, 'status'],
  ['座號為零', add, { seat_number: 0 }, 'seat_number'],
  ['座號超過上限', add, { seat_number: 1000 }, 'seat_number'],
  ['座號是小數', add, { seat_number: 1.5 }, 'seat_number'],
  ['空學生姓名', add, { name: '' }, 'name'],
  ['過長組別編號', add, { group_key: '甲'.repeat(51) }, 'group_key'],
  ['過長頭像', profile, { avatar: '甲'.repeat(201) }, 'avatar'],
  ['沒有要更新的欄位', profile, { name: undefined, seat_number: undefined, avatar: undefined }, 'input'],
  ['無效在學狀態', enrollment, { enrollment_status: '測試狀態' }, 'enrollment_status'],
  ['規則過多', exemptions, { rules: Array(51).fill(rules[0]) }, 'rules'],
  ['規則含多餘鍵', exemptions, { rules: [{ ...rules[0], extra: true }] }, 'rules'],
  ['關鍵字為空', exemptions, { rules: [{ ...rules[0], keyword: '' }] }, 'rules'],
  ['缺少作業類型', exemptions, { rules: [{ keyword: rules[0].keyword }] }, 'rules'],
  ['陣列內有空位', exemptions, { rules: Array(1) }, 'rules'],
])('拒絕%s且清單筆數不變', async (_label, type, patch, field) => {
  await enqueue(add, { ...inputs[add], seat_number: 99 })
  const before = await listOperations(db, scope)
  expect(await create(type, { ...inputs[type], ...patch })).toMatchObject({ kind: 'invalid_input', field })
  expect(await listOperations(db, scope)).toEqual(before)
})

it('選填組別區分省略與空值，頭像可清除且規則可清空', async () => {
  expect((await enqueue(add)).payload).not.toHaveProperty('group_key')
  expect((await enqueue(add, { ...inputs[add], seat_number: 6, group_key: null })).payload.group_key).toBeNull()
  expect((await enqueue(profile, { ...student.key, avatar: null })).payload).toEqual({ ...student.key, avatar: null })
  expect((await enqueue(exemptions, { ...student.key, rules: [] })).payload.rules).toEqual([])
})

it.each(['enrolled', 'home_study'])('新增村民遇到%s占用座號時回傳占用者', async enrollment_status => {
  await seed(studentRow(student.key.student_id, { enrollment_status }))
  expect(await create(add)).toEqual({ kind: 'seat_taken', studentId: student.key.student_id })
  expect(await listOperations(db, scope)).toEqual([])
})

it.each(['transferred', 'archived'])('忽略%s學生的座號占用，也允許替該生改成被占用的座號', async enrollment_status => {
  await seed(studentRow(student.key.student_id, { enrollment_status }))
  const added = await enqueue(add)
  expect(added.payload.seat_number).toBe(5)
  await seed(studentRow('在學測試學生', { seat_number: 8 }))
  expect((await enqueue(profile)).payload.seat_number).toBe(8)
})

it('新增村民能看見另一個連線待送的座號', async () => {
  const input = { ...inputs[add], seat_number: 6 }
  const first = await enqueue(add, input, scope, otherConnection)
  expect(await create(add, input)).toEqual({ kind: 'seat_taken', studentId: first.payload.student_id })
  expect(await listOperations(db, scope)).toEqual([first])
})

it('新增村民能看見建班預估的座號', async () => {
  const { classId, studentIds, operation } = await newClass()
  const context = { ...scope, classId }
  expect(await create(add, { ...inputs[add], seat_number: 2 }, context))
    .toEqual({ kind: 'seat_taken', studentId: studentIds[1] })
  expect(await listOperations(db, context)).toEqual([operation])
  expect((await enqueue(add, { ...inputs[add], seat_number: 4 }, context)).payload.seat_number).toBe(4)
})

it('改村民資料拒絕他人座號，允許原座號或只改姓名', async () => {
  const other = '另一位測試學生'
  await seed(studentRow(student.key.student_id), studentRow(other, { seat_number: 8 }))
  expect(await create(profile)).toEqual({ kind: 'seat_taken', studentId: other })
  expect(await listOperations(db, scope)).toEqual([])
  await enqueue(profile, { ...student.key, seat_number: 5 })
  await enqueue(profile, { ...student.key, name: '測試新姓名' })
})

it('改座號與離校的待送預估會釋放舊座號', async () => {
  await seed(studentRow(student.key.student_id))
  await enqueue(profile)
  await enqueue(add)
  await enqueue(enrollment, { ...student.key, enrollment_status: 'transferred' })
  await enqueue(add, { ...inputs[add], seat_number: 8 })
})

it('改班級資訊、封存與解除封存更新預估並保留已確認版本', async () => {
  await seed(classRow)
  const edit = await enqueue(updateInfo)
  const archived = await enqueue(setStatus)
  expect((await projected()).rows).toEqual([expect.objectContaining({
    ...classTarget, rev: 2, value: { ...classRow.value, ...info, status: 'archived' },
    pendingOperations: [marker(edit), marker(archived)],
  })])
  await enqueue(setStatus, { ...classTarget.key, status: 'active' })
  expect((await projected()).rows[0].value.status).toBe('active')
})

it.each([undefined, 'unassigned'])('新增村民以組別 %s 預估學生與零餘額帳戶', async group_key => {
  const operation = await enqueue(add, { ...inputs[add], group_key })
  const { student_id } = operation.payload
  expect((await projected()).rows).toEqual([
    expect.objectContaining({
      ...studentTarget(student_id), rev: null, pendingOperations: [marker(operation)],
      value: {
        ...inputs[add], group_key: group_key ?? null, enrollment_status: 'enrolled', avatar: null,
        exempt_rules: [], exempt_subjects: [],
      },
    }),
    expect.objectContaining({
      entity: 'account', key: { student_id }, rev: null, pendingOperations: [marker(operation)],
      value: { balance: 0, total_earned: 0 },
    }),
  ])
})

it('改村民資料只更新指定欄位，在學狀態與免交規則各自整份取代', async () => {
  const row = studentRow(student.key.student_id, { exempt_rules: [{ keyword: '原關鍵字', taskType: '原類型' }] })
  await seed(row)
  const edit = await enqueue(profile, { ...student.key, avatar: null })
  expect((await projected()).rows[0].value).toEqual({ ...row.value, avatar: null })
  const status = await enqueue(enrollment)
  const ruleEdit = await enqueue(exemptions)
  expect((await projected()).rows[0]).toMatchObject({
    ...student, rev: row.rev, pendingOperations: [marker(edit), marker(status), marker(ruleEdit)],
    value: { ...row.value, avatar: null, enrollment_status: 'home_study', exempt_rules: rules },
  })
  expect((await projected()).rows[0].value.exempt_rules).toEqual(rules)
})

it('缺少班級列或學生列時保留未能預估標記', async () => {
  const operations = []
  for (const type of [updateInfo, setStatus, profile, enrollment, exemptions]) {
    operations.push(await enqueue(type))
  }
  expect(await projected()).toEqual({ rows: [], unprojectedOperations: operations.map(marker) })
})

it.each(['student', 'account'])('新增村民預估保留已確認的 %s 並補另一列', async entity => {
  const operation = await enqueue(add)
  const { student_id } = operation.payload
  const existing = entity === 'student'
    ? studentRow(student_id)
    : { entity, key: { student_id }, rev: 7, value: { balance: 10, total_earned: 11 } }
  await seed(existing)
  const { rows } = await projected()
  expect(rows).toHaveLength(2)
  expect(rows.find(row => row.entity === entity))
    .toEqual(expect.objectContaining({ ...existing, pendingOperations: [] }))
  expect(rows.find(row => row.entity !== entity).pendingOperations).toEqual([marker(operation)])
})

it.each(Object.keys(inputs))('%s 描述版本目標、目標列與主體', async type => {
  const operation = await enqueue(type)
  const isClass = type === updateInfo || type === setStatus
  const subject = isClass ? classTarget : studentTarget(operation.payload.student_id)
  const expected = { targets: [subject], subject }
  if (type !== add) expected.expectTarget = subject
  expect(describeTargets(operation)).toEqual(expected)
  if (isClass) expect(describeTargets({ type, payload: operation.payload })).toEqual({ targets: [] })
})

it.each(Object.keys(inputs))('%s 遇到沒有建成的班級或未登入時不寫入', async type => {
  await saveClassState(db, scope, { notCreated: true })
  expect(await create(type)).toMatchObject({ kind: 'storage_error', code: 'CLASS_NOT_CREATED' })
  await saveClassState(db, scope, { notCreated: false })
  await deleteLocalLogin(db)
  expect(await create(type)).toMatchObject({ kind: 'storage_error', code: 'LOGIN_REQUIRED' })
  expect(await listOperations(db, scope)).toEqual([])
})
