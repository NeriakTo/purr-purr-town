import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { appStore } from '../app/app-store.js'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { createSubmissionStatus } from '../ops/index.js'
import { listOperations, openQueueDatabase, runStorageTransaction, saveClassState, saveLocalLogin } from '../storage/queue-storage.js'
import { readPassport, writePassport } from './passport-data.js'
import { editFields, editPlan, passportModel, submissionPlan, inventoryOutcome } from './passport-model.js'
import { taskUndoConflicts } from './passport-undo.js'

const scope = { accountId: 'test-account', classId: 'test-class' }
const studentId = 'test-student'
const studentKey = { student_id: studentId }
const student = {
  entity: 'student', key: studentKey, rev: 3,
  value: { name: '測試原名', seat_number: 9, enrollment_status: 'enrolled', exempt_subjects: ['國語'], exempt_rules: [{ keyword: '船', taskType: '舊任務類型' }] },
}
const task = id => ({ entity: 'task', key: { task_id: id }, rev: 1, value: { due_on: '2026-11-11', title: id } })
const base = editFields(student.value)
const day = '2026-11-11'
let db
let currentScope
let changes

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  currentScope = scope
  vi.spyOn(appStore, 'getState').mockImplementation(() => ({ db, scope: currentScope, login: { accountId: scope.accountId } }))
  changes = vi.spyOn(appStore, 'notifyDataChanged').mockImplementation(() => {})
  await saveLocalLogin(db, { accountId: scope.accountId })
  await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, [student, task('test-one'), task('test-two')]))
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
})

const write = (plan, single) => writePassport({ db, scope, studentId, plan, single })
const read = () => readPassport(db, scope, studentId)
const edit = draft => snapshot => {
  const model = passportModel(snapshot, studentId, day, day)
  return editPlan(studentId, base, draft, editFields(model.student), model.students)
}

it('編輯批次以確認版次起算，後筆以同一學生操作編號串接並預估，清空不用交的科目', async () => {
  const draft = { ...base, name: '測試新名', seat_number: '12', enrollment_status: 'home_study', exempt_subjects: [] }
  const result = await write(edit(draft))
  expect(result.kind).toBe('created')
  const [profile, enrollment, rules] = result.operations
  expect(profile).toMatchObject({ expect: { rev: 3 }, payload: { student_id: studentId, name: draft.name, seat_number: 12 } })
  expect(enrollment).toMatchObject({ expect: { after_op: profile.op_id }, payload: { student_id: studentId, enrollment_status: 'home_study' } })
  expect(rules).toMatchObject({ expect: { after_op: enrollment.op_id }, type: 'student.set_exempt_subjects', payload: { student_id: studentId, subjects: [] } })
  const { confirmed, rows } = await read()
  expect(confirmed.find(row => row.entity === 'student').value).toEqual(student.value)
  expect(rows.find(row => row.entity === 'student').value).toEqual({ ...student.value, name: draft.name,
    seat_number: 12, enrollment_status: 'home_study', exempt_subjects: [] })
  expect(changes).toHaveBeenCalledTimes(1)
})

it('規則舊值未變時保留，單欄送出不附帶其他欄位', async () => {
  const result = await write(edit({ ...base, name: '測試新名' }))
  expect(result.operations).toMatchObject([{ type: 'student.update_profile', payload: { student_id: studentId, name: '測試新名' } }])
  expect(Object.keys(result.operations[0].payload)).toEqual(['student_id', 'name'])
  expect((await read()).rows.find(row => row.entity === 'student').value.exempt_rules).toEqual(student.value.exempt_rules)
})

it('空白、座號不合法、他台同欄異動及座號占用都不建單', async () => {
  expect((await write(edit({ ...base, name: ' ' }))).kind).toBe('invalid_name')
  expect((await write(edit({ ...base, seat_number: '1.5' }))).kind).toBe('invalid_seat')
  await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, [{ ...student, key: { student_id: 'test-other' },
      value: { ...student.value, seat_number: 12 } }, { ...student, rev: 4, value: { ...student.value, name: '測試他台' } }]))
  expect((await write(edit({ ...base, seat_number: '12' }))).kind).toBe('seat_taken')
  expect((await write(edit({ ...base, name: '測試草稿' }))).kind).toBe('changed')
  expect(await listOperations(db, scope)).toEqual([])
})

it('批次本機寫到第二個欄位失敗時全部回滾，沒有待送通知', async () => {
  const input = ['']
  const result = await write(edit({ ...base, name: '測試未存', exempt_subjects: input }))
  expect(result.kind).toBe('invalid_input')
  expect(await listOperations(db, scope)).toEqual([])
  let checks = 0
  const conflict = await write(snapshot => {
    if (++checks === 2) return { kind: 'changed' }
    return edit({ ...base, name: '測試未存', enrollment_status: 'archived' })(snapshot)
  })
  expect(conflict.kind).toBe('changed')
  expect(checks).toBe(2)
  expect(await listOperations(db, scope)).toEqual([])
  expect(changes).not.toHaveBeenCalled()
})

it('送出前才標記沒有建成，操作交易仍拒絕，連既有帶狀態的列也不改', async () => {
  const single = async (...args) => {
    await saveClassState(db, scope, { notCreated: true })
    return createSubmissionStatus(...args)
  }
  const result = await write(() => ({
    kind: 'ready', items: [{ type: 'submission.set_status', input: { ...studentKey, task_id: 'test-one', status: 'leave' } }],
  }), single)
  expect(result).toEqual({ kind: 'not_created' })
  expect(await listOperations(db, scope)).toEqual([])
  expect(changes).not.toHaveBeenCalled()
})

it('初次讀到沒有建成時不呼叫建立操作', async () => {
  await saveClassState(db, scope, { notCreated: true })
  const single = vi.fn(async () => ({ kind: 'ready' }))
  const result = await write(edit({ ...base, name: '測試未存' }), single)
  expect(result).toEqual({ kind: 'not_created' })
  expect(single).not.toHaveBeenCalled()
})

it('未裁決列只允許補交，整批請假阻擋，等值狀態零筆', () => {
  const tasks = [{ id: 'A', status: 'pending' }, { id: 'B', status: 'missing', restricted: true }]
  expect(submissionPlan(studentId, tasks, ['A', 'B'], 'leave')).toEqual({ kind: 'legacy_restricted' })
  expect(submissionPlan(studentId, tasks, ['B'], 'makeup').items).toEqual([
    { type: 'submission.set_status', input: { ...studentKey, task_id: 'B', status: 'makeup' } },
  ])
  expect(submissionPlan(studentId, tasks, ['A'], 'pending').items).toEqual([])
})

it('核銷只承認本筆收據或有同一操作與物品鍵的權威資料', () => {
  const operation = { op_id: 'ours', payload: { item_id: 'item-one' } }
  const other = { entity: 'inventory_item', key: { item_id: 'item-one' }, value: { status: 'used' }, last_op_id: 'theirs' }
  const data = { confirmed: [other], attention: [], queue: [], operations: [] }
  expect(inventoryOutcome(data, operation, null, false)).toBe('confirming')
  expect(inventoryOutcome(data, operation, { op_id: 'theirs', outcome: 'committed' }, false)).toBe('confirming')
  expect(inventoryOutcome(data, operation, { op_id: 'ours', outcome: 'committed' }, false)).toBe('committed')
  expect(inventoryOutcome({ ...data, confirmed: [{ ...other, last_op_id: undefined }] }, operation, null, false)).toBe('confirming')
  expect(inventoryOutcome({ ...data, confirmed: [{ ...other, last_op_id: 'ours' }] }, operation, null, false)).toBe('committed')
  expect(inventoryOutcome({ ...data, attention: [{ op_id: 'ours', code: 'ITEM_ALREADY_USED' }] }, operation, null, false)).toBe('rejected')
  expect(inventoryOutcome({ ...data, confirmed: [{ ...other, value: { status: 'held' } }] }, operation, null, true)).toBe('processing')
})

it('只把有真拒絕收據及同一位村民的撤銷帶回任務列', () => {
  const operation = { op_id: 'undo', type: 'op.undo', payload: { target_op_id: 'previous' } }
  const previous = { op_id: 'previous', type: 'submission.set_status', payload: { student_id: studentId, task_id: 'task' } }
  const data = { operations: [previous], attention: [{
    op_id: 'undo', code: 'UNDO_CONFLICT', operation, receipt: { op_id: 'undo', status: 'rejected',
      current: { reason: 'basis_changed', rev: 2, value: { status: 'leave' } } },
  }] }
  const model = { current: [{ id: 'task', title: '測試任務' }], history: [] }
  expect(taskUndoConflicts(data, studentId, model)).toEqual([
    { id: 'undo', card: 'status-changed', taskId: 'task', subject: '測試任務', now: '請假' },
  ])
  expect(taskUndoConflicts(data, 'test-other', model)).toEqual([])
})
