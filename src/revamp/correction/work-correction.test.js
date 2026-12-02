import { randomUUID } from 'node:crypto'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { applyReadRowsInTransaction, applyReceiptInTransaction, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { createOperationBatch, describeTargets, projectors } from '../ops/index.js'
import * as undo from '../ops/undo.js'
import { createCorrectionBatch, queueAutomaticCorrectionUndos, readCorrectionResults, restoreCorrectionBatch } from './correction-results.js'
import { registerSettlementObserver, writeReceipts } from '../sender/sender-storage.js'
import { schoolworkSettlementObserver } from '../sender/schoolwork-settlement.js'
import { withScopeLogin } from '../session/login-identity.js'
import {
  clearLocalClass, getClassState, listNeedsAttention, listNeedsAttentionInTransaction, listOperations, openQueueDatabase,
  readLocalClassClear, saveAccountSetting, saveClassState, saveLocalLogin, runStorageTransaction,
} from '../storage/queue-storage.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const taskId = '測試作業1'
const options = { randomUUID, now: () => Date.parse('2026-11-29T08:00:00Z') }
const input = student_id => ({ task_id: taskId, student_id, correction_id: randomUUID(), due_on: null })
const item = (type, input) => ({ type: 'correction.' + type, input })
const applier = { stores: RECEIPT_APPLY_STORES, applyReceipt: applyReceiptInTransaction, observeSubmitSequence: observeSubmitSequenceInTransaction }
let db
let factory
beforeEach(async () => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  factory = new IDBFactory()
  db = await openQueueDatabase({ factory })
  await saveLocalLogin(db, { accountId: scope.accountId })
})
afterEach(() => {
  registerSettlementObserver()
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const rows = async () => (await readProjectedRows(db, scope, projectors)).rows
const round = async id => (await rows()).find(row => row.entity === 'correction' && row.key.correction_id === id)
const seed = entries => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx => applyReadRowsInTransaction(tx, scope, entries))

function receipt(operation, status, changes = [], current, seq = 1) {
  return { op_id: operation.op_id, status, code: current ? 'UNDO_CONFLICT' : status === 'rejected' ? 'INVALID_TRANSITION' : 'OK',
    class_seq: status === 'committed' ? seq : null, changes, current,
    result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] }, warnings: [] }
}
function settle(...receipts) {
  return writeReceipts(db, scope, { actions: receipts.map(entry => ({ op_id: entry.op_id, receipt: entry,
    code: entry.code, type: entry.status === 'rejected' ? 'needs_attention' : 'remove' })) }, applier, options.now)
}
function change(fields, status, rev) {
  return { entity: 'correction', key: { correction_id: fields.correction_id }, prev_rev: rev - 1, rev,
    prev_value: {}, value: { ...fields, status } }
}

test('同作業座號格擋住待送與舊交回，已結束可以另開一輪', async () => {
  const pending = input('測試01')
  await seed([change(input('測試02'), 'returned', 2), change(input('測試03'), 'confirmed', 2)])
  const result = await createOperationBatch(db, scope, [item('require', pending)], options)
  expect(result.kind).toBe('created')
  expect(result.operations[0].payload).toMatchObject({ ...pending, due_on: null })
  expect(result.operations[0].payload).not.toHaveProperty('calibrated_occurred_at')
  const { blockedCorrectionStudents } = await import('./correction-model.js')
  expect([...blockedCorrectionStudents(await rows(), taskId)].sort()).toEqual(['測試01', '測試02'])
  expect((await createOperationBatch(db, scope, [item('require', input('測試01'))], options)).kind).toBe('correction_open')
  const sameStudent = [input('測試04'), input('測試04')]
  expect((await createOperationBatch(db, scope, sameStudent.map(entry => item('require', entry)), options)).kind).toBe('correction_open')
  const sameId = [input('測試04'), input('測試05')]
  sameId[1].correction_id = sameId[0].correction_id
  expect((await createOperationBatch(db, scope, sameId.map(entry => item('require', entry)), options)).kind).toBe('correction_id_used')
  expect((await createOperationBatch(db, scope, [item('require', input('測試03'))], options)).kind).toBe('created')
  expect((await createOperationBatch(db, scope, [item('require', { ...input('測試04'), due_on: '2026-02-30' })], options)).kind).toBe('invalid_input')
})

test('離線先記再收採 after_op，同一訂正在待送中擋住第二次確認', async () => {
  const fields = input('測試01')
  const recorded = await createOperationBatch(db, scope, [item('require', fields)], options)
  expect(recorded.kind).toBe('created')
  expect((await round(fields.correction_id)).value.status).toBe('required')
  const confirmed = await createOperationBatch(db, scope, [item('confirm', fields)], options)
  expect(confirmed.operations[0]).toMatchObject({
    payload: { correction_id: fields.correction_id }, expect: { after_op: recorded.operations[0].op_id },
  })
  expect((await round(fields.correction_id)).value.status).toBe('confirmed')
  expect((await createOperationBatch(db, scope, [item('confirm', fields)], options)).kind).toBe('correction_not_open')
})

test('另一台已收時，拒絕會移除已訂正投影並保留舊交回與失敗紀錄', async () => {
  const fields = input('測試02')
  await seed([change(fields, 'returned', 2)])
  const { operations } = await createOperationBatch(db, scope, [item('confirm', fields)], options)
  expect(operations[0].expect).toEqual({ rev: 2 })
  expect((await round(fields.correction_id)).value.status).toBe('confirmed')
  await settle(receipt(operations[0], 'rejected'))
  expect((await round(fields.correction_id)).value.status).toBe('returned')
  const records = await runStorageTransaction(db, 'needsAttention', 'readonly', tx => listNeedsAttentionInTransaction(tx, scope))
  expect(records).toMatchObject([{ op_id: operations[0].op_id, reason: 'INVALID_TRANSITION' }])
})

test('待送取消維持記訂正與收訂正互斥，拒絕後回復原輪', async () => {
  const fields = input('測試02')
  const { blockedCorrectionStudents, trackedCorrections } = await import('./correction-model.js')
  const roster = [{ id: fields.student_id, status: 'enrolled' }]
  await seed([change(fields, 'returned', 2), { entity: 'task', key: { task_id: taskId }, rev: 1, value: { title: taskId } }])
  const cancel = reverse_effects => createOperationBatch(db, scope, [item('cancel', { ...fields, reverse_effects })], options)
  expect((await cancel('false')).kind).toBe('invalid_input')
  const { operations: [pending] } = await cancel(false)
  expect(pending).toMatchObject({ payload: { correction_id: fields.correction_id, reverse_effects: false }, expect: { rev: 2 } })
  expect((await round(fields.correction_id)).value.status).toBe('cancelled')
  expect(blockedCorrectionStudents(await rows(), taskId)).toEqual(new Set([fields.student_id]))
  expect(trackedCorrections(await rows(), roster)[0].entries[0]).toMatchObject({ pendingCancel: true, disabled: true })
  expect((await cancel(true)).kind).toBe('correction_not_open')
  expect((await createOperationBatch(db, scope, [item('confirm', fields)], options)).kind).toBe('correction_not_open')
  expect((await createOperationBatch(db, scope, [item('require', input(fields.student_id))], options)).kind).toBe('correction_open')
  await settle(receipt(pending, 'rejected'))
  expect((await round(fields.correction_id)).value.status).toBe('returned')
  expect(trackedCorrections(await rows(), roster)[0].entries[0]).toMatchObject({ pendingCancel: false, disabled: false })
})

test('同輪離線先記再取消使用 after_op', async () => {
  const fields = input('測試01')
  const { operations: [recorded] } = await createOperationBatch(db, scope, [item('require', fields)], options)
  const { operations: [cancelled] } = await createOperationBatch(db, scope, [item('cancel', { ...fields, reverse_effects: true })], options)
  expect(cancelled.expect).toEqual({ after_op: recorded.op_id })
})

test('退回只比原輪版本，排入兩個目標並鎖住相依輪，拒收回到原輪', async () => {
  const original = { ...input('測試01'), round: 1, due_on: '2026-12-04' }
  const cancelled = { ...input('測試01'), round: 2 }
  const next = randomUUID()
  await seed([
    change(original, 'confirmed', 2), change(cancelled, 'cancelled', 2),
    { entity: 'task', key: { task_id: taskId }, rev: 1, value: { title: taskId } },
    { entity: 'student', key: { student_id: original.student_id }, rev: 1, value: { enrollment_status: 'enrolled' } },
  ])
  const submit = (type, entry) => createOperationBatch(db, scope, [item(type, entry)], options)
  const result = await submit('redo', { correction_id: original.correction_id,
    next_correction_id: next, next_due_on: null, seen: { rev: 2, status: 'confirmed' } })
  expect(result.kind).toBe('created')
  const [op] = result.operations
  expect(op.payload).toEqual({ correction_id: original.correction_id, next_correction_id: next, next_due_on: null })
  expect(op.expect).toEqual({ rev: 2 })
  expect(describeTargets(op).targets).toEqual([original.correction_id, next].map(correction_id =>
    ({ entity: 'correction', key: { correction_id } })))
  expect((await round(original.correction_id)).value).toMatchObject({ status: 'redo', due_on: original.due_on })
  expect((await round(next)).value).toMatchObject({ status: 'required', task_id: taskId,
    student_id: original.student_id, due_on: null, note: null, overdue_on: null })
  expect((await submit('confirm', { correction_id: next })).kind).toBe('correction_not_open')
  expect((await submit('cancel', { correction_id: next, reverse_effects: false })).kind).toBe('correction_not_open')
  expect((await submit('set_due', { correction_id: next, due_on: null })).kind).toBe('correction_not_open')
  await settle(receipt(op, 'rejected'))
  expect((await round(original.correction_id)).value.status).toBe('confirmed')
  expect(await round(next)).toBeUndefined()
  expect((await listOperations(db, scope))).toEqual([])
})

test('改期限鎖定表單所見版本，保持顯式 null 及逾期資料，拒收退回讀值', async () => {
  const fields = { ...input('測試01'), round: 1, due_on: '2026-12-04', overdue_on: '2026-12-05', note: '測試備註' }
  await seed([
    change(fields, 'returned', 3),
    { entity: 'task', key: { task_id: taskId }, rev: 1, value: { title: taskId } },
    { entity: 'student', key: { student_id: fields.student_id }, rev: 1, value: { enrollment_status: 'enrolled' } },
  ])
  const submit = (rev, due_on) => createCorrectionBatch(db, scope,
    [item('set_due', { correction_id: fields.correction_id, due_on, seen: { rev, status: 'returned' } })], taskId, options)
  expect(await submit(3, '2026-02-30')).toMatchObject({ kind: 'invalid_input', field: 'due_on' })
  expect(await submit(2, null)).toMatchObject({ kind: 'stale' })
  expect(await listOperations(db, scope)).toEqual([])
  const result = await submit(3, null)
  expect(result.kind).toBe('created')
  const [op] = result.operations
  expect(op).toMatchObject({ expect: { rev: 3 } })
  expect(op.payload).toEqual({ correction_id: fields.correction_id, due_on: null })
  expect((await round(fields.correction_id)).value).toMatchObject({ ...fields, status: 'returned', due_on: null })
  expect(await submit(3, null)).toMatchObject({ kind: 'correction_not_open' })
  await settle(receipt(op, 'rejected'))
  expect((await round(fields.correction_id)).value).toMatchObject({ ...fields, status: 'returned' })
})

test('混合復原逐筆送撤銷或取消，重開後只補一筆，衝突不計入已復原', async () => {
  const fields = ['測試01', '測試02', '測試03'].map(input)
  const { createCorrectionBatch, readCorrectionResults, restoreCorrectionBatch, queueAutomaticCorrectionUndos } =
    await import('./correction-results.js')
  const { schoolworkSettlementObserver } = await import('../sender/schoolwork-settlement.js')
  registerSettlementObserver(schoolworkSettlementObserver)
  await seed([change(fields[0], 'returned', 1), change(fields[1], 'required', 1), change(fields[2], 'required', 1)])
  const { operations: [a, b, c] } = await createCorrectionBatch(db, scope,
    fields.map(entry => item('confirm', entry)), taskId, options)
  await settle(receipt(a, 'committed', [change(fields[0], 'confirmed', 2)]),
    receipt(b, 'committed', [change(fields[1], 'confirmed', 2)], undefined, 2))
  expect(await restoreCorrectionBatch(db, scope, a.op_id, options)).toBe('updated')
  expect(await listOperations(db, scope)).toMatchObject([
    { op_id: c.op_id, status: 'cancelling' },
    { type: 'op.undo', payload: { target_op_id: a.op_id } },
    { type: 'op.undo', payload: { target_op_id: b.op_id } },
  ])
  db.close()
  db = await openQueueDatabase({ factory })
  const late = receipt(c, 'committed', [change(fields[2], 'confirmed', 2)], undefined, 3)
  await settle(late)
  await settle(late)
  expect(await Promise.all([
    queueAutomaticCorrectionUndos(db, scope.accountId, { operationOptions: options }),
    queueAutomaticCorrectionUndos(db, scope.accountId, { operationOptions: options }),
  ])).toContain(true)
  const undos = await listOperations(db, scope)
  expect(undos.map(op => op.payload.target_op_id)).toEqual([a.op_id, b.op_id, c.op_id])
  await settle(receipt(undos[0], 'committed', [change(fields[0], 'returned', 3)], undefined, 4),
    receipt(undos[1], 'rejected', [], { reason: 'open_round_exists' }))
  expect((await round(fields[0].correction_id)).value.status).toBe('returned')
  expect((await round(fields[1].correction_id)).value.status).toBe('confirmed')
  const [batch] = await readCorrectionResults(db, scope)
  expect(batch).toMatchObject({ restored: true, rows: [
    { undo: { kind: 'committed' } }, { undo: { kind: 'rejected', receipt: { code: 'UNDO_CONFLICT' } } },
    { undo: { kind: 'pending' } },
  ] })
  const { summarizeCorrectionBatch } = await import('./correction-model.js')
  expect(summarizeCorrectionBatch(batch)).toMatchObject({ restored: 1, conflicts: [batch.rows[1]], pending: 1 })
})

async function reselectCorrectionClass() {
  const login = { accountId: scope.accountId, loggedInAt: options.now() }
  const oldScope = withScopeLogin({ ...scope }, login)
  await saveLocalLogin(db, login)
  await saveAccountSetting(db, scope.accountId, 'teacherPin', { status: 'unset' })
  await saveClassState(db, oldScope, { classSummary: { name: '測試班級' } })
  expect(await clearLocalClass(db, oldScope, await readLocalClassClear(db, oldScope))).toEqual({ kind: 'cleared' })
  const { clearGeneration } = await getClassState(db, scope)
  expect(clearGeneration).toBe(1)
  const current = withScopeLogin({ ...scope, clearGeneration }, login)
  await saveClassState(db, current, { classSummary: { name: '測試班級' }, clearedLocally: false })
  return { oldScope, current, login }
}

async function abandonCorrectionWithCommittedReceipt(current) {
  const fields = input('測試01')
  await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
    applyReadRowsInTransaction(tx, current, [change(fields, 'returned', 1)]))
  registerSettlementObserver(schoolworkSettlementObserver)
  const result = await createCorrectionBatch(db, current, [item('confirm', fields)], taskId, options)
  expect(result.kind).toBe('created')
  const [operation] = result.operations
  expect(await restoreCorrectionBatch(db, current, operation.op_id, options)).toBe('updated')
  expect(await listOperations(db, current)).toMatchObject([{ op_id: operation.op_id, status: 'cancelling' }])
  const original = receipt(operation, 'committed', [change(fields, 'confirmed', 2)], undefined, 2)
  await writeReceipts(db, current, { actions: [{ op_id: operation.op_id, type: 'remove', receipt: original }] }, applier, options.now)
  expect(await readCorrectionResults(db, current)).toMatchObject([
    { rows: [{ original: { kind: 'committed' }, abandonRequested: true }] },
  ])
  return operation
}

test('清除並重選後，訂正放棄的原收據只以新代次補一筆復原', async () => {
  const { oldScope, current } = await reselectCorrectionClass()
  expect(await createCorrectionBatch(db, oldScope, [item('confirm', input('測試01'))], taskId, options))
    .toMatchObject({ kind: 'storage_error', code: 'STALE_CLASS' })
  const original = await abandonCorrectionWithCommittedReceipt(current)
  const scan = () => queueAutomaticCorrectionUndos(db, scope.accountId, { operationOptions: options })
  expect((await Promise.all([scan(), scan()])).sort()).toEqual([false, true])
  expect(await scan()).toBe(false)
  expect(await listOperations(db, current)).toMatchObject([
    { type: 'op.undo', clearGeneration: current.clearGeneration, payload: { target_op_id: original.op_id } },
  ])
})

test('訂正掃描後再清除，舊代次不能入列或寫回意圖', async () => {
  const { current } = await reselectCorrectionClass()
  await abandonCorrectionWithCommittedReceipt(current)
  const snapshot = await readLocalClassClear(db, current)
  const createUndo = undo.createUndoOperations
  const attempt = vi.spyOn(undo, 'createUndoOperations').mockImplementationOnce(async (...args) => {
    expect(await clearLocalClass(db, current, snapshot)).toEqual({ kind: 'cleared' })
    return createUndo(...args)
  })
  expect(await queueAutomaticCorrectionUndos(db, scope.accountId, { operationOptions: options })).toBe(false)
  expect(attempt).toHaveBeenCalledTimes(1)
  expect(await attempt.mock.results[0].value).toMatchObject({ kind: 'storage_error', code: 'STALE_CLASS' })
  expect(await getClassState(db, current)).toMatchObject({ clearGeneration: 2, clearedLocally: true })
  expect(await listOperations(db, current)).toEqual([])
  expect(await readCorrectionResults(db, current)).toEqual([])
  expect(await listNeedsAttention(db, current)).toEqual([])
})

test('訂正掃描後同帳重新登入，舊登入的復原仍由 STALE_LOGIN 擋下', async () => {
  const { current, login } = await reselectCorrectionClass()
  await abandonCorrectionWithCommittedReceipt(current)
  const originalResults = await readCorrectionResults(db, current)
  const createUndo = undo.createUndoOperations
  const attempt = vi.spyOn(undo, 'createUndoOperations').mockImplementationOnce(async (...args) => {
    await saveLocalLogin(db, { ...login, loggedInAt: login.loggedInAt + 1 })
    return createUndo(...args)
  })
  expect(await queueAutomaticCorrectionUndos(db, scope.accountId, { operationOptions: options })).toBe(false)
  expect(attempt).toHaveBeenCalledTimes(1)
  expect(await attempt.mock.results[0].value).toMatchObject({ kind: 'storage_error', code: 'STALE_LOGIN' })
  expect(await listOperations(db, current)).toEqual([])
  expect(await readCorrectionResults(db, current)).toEqual(originalResults)
})
