import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import {
  deleteLocalLogin, listOperations, openQueueDatabase, removeOperation, runStorageTransaction, saveLocalLogin,
} from '../storage/queue-storage.js'
import { createOperation, describeTargets, projectors } from './index.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const date = '2026-11-23'
const otherDate = '2026-11-24'
const student_id = '測試學生'
const student_ids = [student_id, '測試學生乙']
const announcement_id = '測試公告'
const duty = { entity: 'duty', key: { date } }
const announcement = { entity: 'announcement', key: { announcement_id } }
const account = { entity: 'account', key: { student_id } }
const inputs = {
  'duty.set': { date, student_ids },
  'duty.pay': { date },
  'announcement.save': { announcement_id, text: '測試文字' },
  'announcement.remove': { announcement_id },
}
let db
let options

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId })
  let next = 0
  options = {
    now: () => 0,
    randomUUID: () => '00000000-0000-4000-8000-' + String(++next).padStart(12, '0'),
    isConnectionReady: () => false,
  }
})
afterEach(() => db.close())

const seed = (...rows) => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, rows))
const create = (type, input = inputs[type]) => createOperation(db, scope, type, input, options)
const queued = () => listOperations(db, scope)
const projected = () => readProjectedRows(db, scope, projectors)

async function enqueue(type, input) {
  const result = await create(type, input)
  expect(result.kind).toBe('created')
  return result.operation
}

it.each(Object.entries(inputs))('%s 離線仍保存且只保存允許的鍵', async (type, payload) => {
  const operation = await enqueue(type, { ...payload, ignored: '不送出的欄位' })
  expect(await queued()).toEqual([operation])
  expect(operation.type).toBe(type)
  expect(operation.payload).toEqual(payload)
})

it('值日薪資只在旗標為真時保存，佇列與提交本文都省略版本條件', async () => {
  await enqueue('duty.pay', { date, include_legacy_periods: false })
  await enqueue('duty.pay', { date: otherDate, include_legacy_periods: true })
  const operations = await queued()
  expect(operations.map(op => op.payload)).toEqual([{ date }, { date: otherDate, include_legacy_periods: true }])
  const { bodies } = splitSubmitBatches({ classId: scope.classId, operations })
  expect(bodies).toHaveLength(1)
  const submitted = JSON.parse(bodies[0]).ops
  expect(submitted.map(op => op.op_id)).toEqual(operations.map(op => op.op_id))
  for (const operation of [...operations, ...submitted]) expect(operation).not.toHaveProperty('expect')
})

it('值日名單未建立時比對第零版', async () => {
  expect((await enqueue('duty.set')).expect).toEqual({ rev: 0 })
})

it('值日名單本機已有版本時比對確認版', async () => {
  await seed({ ...duty, rev: 2, value: { student_ids: [] } })
  expect((await enqueue('duty.set')).expect).toEqual({ rev: 2 })
})

it('同日值日名單接續未結清操作，不同日各自選版本', async () => {
  const first = await enqueue('duty.set')
  expect((await enqueue('duty.set', { date, student_ids: [] })).expect).toEqual({ after_op: first.op_id })
  expect((await enqueue('duty.set', { date: otherDate, student_ids })).expect).toEqual({ rev: 0 })
})

it('新增公告產生可供呼叫端取得的第 4 版小寫 UUID 並比對第零版', async () => {
  const operation = await enqueue('announcement.save', { text: '測試新公告' })
  const { announcement_id } = operation.payload
  expect(announcement_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(operation.payload).toEqual({ announcement_id, text: '測試新公告' })
  expect(operation.expect).toEqual({ rev: 0 })
  expect(await queued()).toEqual([operation])
})

it('修改公告時比對本機確認版並保存選填欄位', async () => {
  await seed({ ...announcement, rev: 3, value: { text: '舊文字', color: '藍色', rotation: 15, removed: false } })
  const input = { ...inputs['announcement.save'], color: '', rotation: -360 }
  const operation = await enqueue('announcement.save', input)
  expect(operation.expect).toEqual({ rev: 3 })
  expect(operation.payload).toEqual(input)
})

it('公告明確傳入空值或範圍內的小數時保留原值', async () => {
  const input = { ...inputs['announcement.save'], color: null, rotation: null }
  expect((await enqueue('announcement.save', input)).payload).toEqual(input)
  const updated = { ...input, color: '喵'.repeat(30), rotation: 359.5 }
  expect((await enqueue('announcement.save', updated)).payload).toEqual(updated)
})

it('新增後移除同一則公告會接續新增的版本', async () => {
  const first = await enqueue('announcement.save', { text: '測試新公告' })
  const removal = await enqueue('announcement.remove', { announcement_id: first.payload.announcement_id })
  expect(removal.expect).toEqual({ after_op: first.op_id })
})

it.each([
  ['值日設定月份超界', 'duty.set', 'date', '2026-13-01'],
  ['發薪月份超界', 'duty.pay', 'date', '2026-13-01'],
  ['平年二月沒有 29 日', 'duty.set', 'date', '2026-02-29'],
  ['日期年分為零', 'duty.pay', 'date', '0000-01-01'],
  ['學生重複', 'duty.set', 'student_ids', [student_id, student_id]],
  ['學生編號空字串', 'duty.set', 'student_ids', ['']],
  ['學生不是陣列', 'duty.set', 'student_ids', student_id],
  ['學生陣列有空位', 'duty.set', 'student_ids', Array(1)],
  ['發薪旗標為字串', 'duty.pay', 'include_legacy_periods', 'true'],
  ['公告文字空白字串', 'announcement.save', 'text', ''],
  ['公告文字超長', 'announcement.save', 'text', '喵'.repeat(501)],
  ['公告顏色超長', 'announcement.save', 'color', '喵'.repeat(31)],
  ['公告角度超界', 'announcement.save', 'rotation', 361],
  ['公告角度為字串', 'announcement.save', 'rotation', '5'],
  ['公告角度非有限值', 'announcement.save', 'rotation', NaN],
  ['儲存公告編號空字串', 'announcement.save', 'announcement_id', ''],
  ['移除公告沒有編號', 'announcement.remove', 'announcement_id', undefined],
])('%s 時拒絕建立，待送清單筆數維持原樣', async (_label, type, field, value) => {
  await enqueue('duty.set', { date: otherDate, student_ids: [] })
  const before = await queued()
  const input = { ...inputs[type], [field]: value }
  expect(await create(type, input)).toMatchObject({ kind: 'invalid_input', field })
  expect(await queued()).toEqual(before)
})

it('值日名單接受空陣列與存在的閏日', async () => {
  const input = { date: '2028-02-29', student_ids: [] }
  expect((await enqueue('duty.set', input)).payload).toEqual(input)
})

it('發薪須等同日名單結清，其他日期的待送名單不影響', async () => {
  const sameDay = await enqueue('duty.set')
  const anotherDay = await enqueue('duty.set', { date: otherDate, student_ids })
  expect(await create('duty.pay')).toEqual({ kind: 'duty_roster_pending', date })
  expect(await queued()).toEqual([sameDay, anotherDay])

  await removeOperation(db, scope, sameDay.op_id)
  const payment = await enqueue('duty.pay')
  expect(await queued()).toEqual([anotherDay, payment])
})

it('預估值日名單整份換成新名單且帶待送標記', async () => {
  await seed({ ...duty, rev: 2, value: { student_ids: ['舊名單學生'] } })
  const operation = await enqueue('duty.set')
  expect((await projected()).rows).toContainEqual(expect.objectContaining({
    ...duty, value: { student_ids }, pendingOperations: [{ op_id: operation.op_id, status: 'queued' }],
  }))
})

it('儲存已移除的公告會重新啟用並清空省略欄位，接著移除保留其餘值', async () => {
  await seed({ ...announcement, rev: 3, value: { text: '舊文字', color: '藍色', rotation: 15, removed: true } })
  await enqueue('announcement.save')
  const restored = { text: inputs['announcement.save'].text, color: null, rotation: null, removed: false }
  expect((await projected()).rows).toContainEqual(expect.objectContaining({ ...announcement, value: restored }))
  await enqueue('announcement.remove')
  expect((await projected()).rows).toContainEqual(expect.objectContaining({
    ...announcement, value: { ...restored, removed: true },
  }))
})

it('移除本機未讀到的公告時只列為未預估', async () => {
  const operation = await enqueue('announcement.remove')
  expect(await projected()).toEqual({
    rows: [], unprojectedOperations: [{ op_id: operation.op_id, status: 'queued' }],
  })
})

it('值日薪資只列為未預估並保持學生帳戶原值', async () => {
  await seed(
    { ...duty, rev: 2, value: { student_ids: [student_id] } },
    { ...account, rev: 1, value: { balance: 10, total_earned: 12 } },
  )
  const before = await projected()
  const operation = await enqueue('duty.pay')
  expect(await projected()).toEqual({
    rows: before.rows, unprojectedOperations: [{ op_id: operation.op_id, status: 'queued' }],
  })
})

const versionedTarget = target => ({ expectTarget: target, targets: [target], subject: target })
it.each([
  ['duty.set', versionedTarget(duty)],
  ['duty.pay', { targets: [], subject: duty }],
  ['announcement.save', versionedTarget(announcement)],
  ['announcement.remove', versionedTarget(announcement)],
])('%s 描述版本條件、改動目標與操作對象', async (type, expected) => {
  expect(describeTargets(await enqueue(type))).toEqual(expected)
})

it.each(Object.keys(inputs))('%s 缺少登入紀錄時拒絕保存', async type => {
  await deleteLocalLogin(db)
  expect(await create(type)).toMatchObject({ kind: 'storage_error', code: 'LOGIN_REQUIRED' })
  expect(await queued()).toEqual([])
})
