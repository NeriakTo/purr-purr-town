import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReadSync } from './read-sync.js'
import { getDerivedState, listReadOperations, listStudentTransactions } from './read-queries.js'
import {
  connection, deferred, full, incremental, login, lost, now, operationPage, pages,
  scope, singlePage, state, testDatabase, transactionPage,
} from './read-fixtures.test-helper.js'
import { applyReadRowsInTransaction, listConfirmedRows } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import {
  createOperations, deleteLocalLogin, getClassState, runStorageTransaction, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'

let db
beforeEach(async () => { db = await testDatabase() })
afterEach(() => { db.close() })

function reader(transport, options) {
  return createReadSync({ db, transport, now, ...options })
}

const studentId = state.transactions.items[0].student_id
const transactionRows = () => listStudentTransactions(db, scope, studentId)
const operationRows = () => listReadOperations(db, scope)
const accountRow = incremental.rows[0]

function seedRows(rows, target = scope) {
  return runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite',
    tx => applyReadRowsInTransaction(tx, target, rows))
}

it('整班拼齊兩個串流並原樣傳游標', async () => {
  const transport = connection(state, ...pages)
  const onDataUpdated = vi.fn()
  expect(await reader(transport, { onDataUpdated }).readFull(scope)).toEqual({ kind: 'success', mode: 'full', classSeq: state.class_seq })
  expect(await listConfirmedRows(db, scope)).toHaveLength(state.rows.length)
  expect(await transactionRows()).toHaveLength(state.transactions.items.length + transactionPage.items.length)
  expect(await operationRows()).toHaveLength(state.operations.items.length + operationPage.items.length)
  expect(await getDerivedState(db, scope)).toMatchObject({
    legacy_effects: state.legacy_effects, payroll: state.payroll, agent_batches: state.agent_batches,
  })
  expect(await getClassState(db, scope)).toMatchObject({ seenSeq: state.class_seq, appliedSeq: state.class_seq })
  expect((await getClassState(db, scope)).readSyncedSeq).toBe(state.class_seq)
  expect(transport.send.mock.calls.slice(1).map(([request]) => JSON.parse(request.bodyText))).toEqual([
    { class_id: scope.classId, cursor: state.transactions.next }, { class_id: scope.classId, cursor: state.operations.next },
  ])
  expect(onDataUpdated.mock.calls).toEqual([[{ ...scope, mode: 'full' }]])
})

it('首讀只推看過序號且第二個串流遺失時保留已寫入的資料', async () => {
  const finalPage = deferred()
  const transport = connection(state, transactionPage, finalPage.promise)
  const read = reader(transport).readFull(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(3))
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 0, seenSeq: state.class_seq })
  finalPage.resolve(lost)
  expect(await read).toEqual({ kind: 'unreachable' })
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 0 })
  expect(await listConfirmedRows(db, scope)).toHaveLength(state.rows.length)
  expect(await transactionRows()).toHaveLength(2)
  expect(await operationRows()).toHaveLength(1)
})

it('重讀覆寫同編號的兩種紀錄，列數也不增加', async () => {
  const changed = { ...state.operations.items[0], type: '測試覆寫' }
  const repeat = { ...state, operations: { ...state.operations, items: [changed] } }
  const sync = reader(connection(state, ...pages, repeat, ...pages))
  await sync.readFull(scope)
  const counts = async () => [await transactionRows(), await operationRows(), await listConfirmedRows(db, scope)].map(rows => rows.length)
  const before = await counts()
  await sync.readFull(scope)
  expect(await counts()).toEqual(before)
  expect((await operationRows()).at(-1).type).toBe(changed.type)
})

it('從讀取同步序號讀增量並寫完兩個串流', async () => {
  await saveClassState(db, scope, { seenSeq: 20, appliedSeq: 14, readSyncedSeq: 14 })
  const transport = connection(incremental)
  const onDataUpdated = vi.fn()
  expect(await reader(transport, { onDataUpdated }).readChanges(scope)).toEqual({ kind: 'success', mode: 'incremental', classSeq: incremental.class_seq })
  expect(transport.send.mock.calls).toEqual([[{ path: '/api/v2/read/changes', token: login.token,
    bodyText: JSON.stringify({ class_id: scope.classId, since_seq: 14 }) }]])
  expect(await listConfirmedRows(db, scope)).toHaveLength(incremental.rows.length)
  expect(await transactionRows()).toHaveLength(incremental.transactions.length)
  expect(await operationRows()).toHaveLength(incremental.operations.length)
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: incremental.class_seq, seenSeq: 20 })
  expect(onDataUpdated.mock.calls).toEqual([[{ ...scope, mode: 'incremental' }]])
})

it('增量寫入失敗時回滾先寫的列與串流，也不推序號或通知', async () => {
  await saveClassState(db, scope, { seenSeq: 14, appliedSeq: 14 })
  const originalPut = IDBObjectStore.prototype.put
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (...args) {
    if (this.name === 'derivedState') throw new Error('測試寫入失敗')
    return originalPut.apply(this, args)
  })
  const onDataUpdated = vi.fn()
  try {
    const result = await reader(connection(incremental), { onDataUpdated }).readChanges(scope)
    expect(result).toEqual({ kind: 'storage_error' })
  } finally {
    put.mockRestore()
  }
  expect(await listConfirmedRows(db, scope)).toEqual([])
  expect(await operationRows()).toEqual([])
  expect(await transactionRows()).toEqual([])
  expect(await getClassState(db, scope)).toMatchObject({ seenSeq: 14, appliedSeq: 14 })
  expect(onDataUpdated).not.toHaveBeenCalled()
})

it('增量退回整班時直接用回應的游標續讀', async () => {
  await saveClassState(db, scope, { appliedSeq: 3, readSyncedSeq: 3 })
  const lastPage = deferred()
  const transport = connection(full, transactionPage, lastPage.promise)
  const read = reader(transport).readChanges(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(3))
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 3 })
  lastPage.resolve({ ...operationPage, class_seq: full.class_seq + 2 })
  expect(await read).toEqual({ kind: 'success', mode: 'full', classSeq: full.class_seq })
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: full.class_seq, seenSeq: full.class_seq + 2 })
  expect(transport.send.mock.calls.map(([request]) => [request.path, JSON.parse(request.bodyText)])).toEqual([
    ['/api/v2/read/changes', { class_id: scope.classId, since_seq: 3 }],
    ['/api/v2/read/state', { class_id: scope.classId, cursor: full.transactions.next }],
    ['/api/v2/read/state', { class_id: scope.classId, cursor: full.operations.next }],
  ])
})

it('舊列與舊回應序號都不能覆蓋較新的本機資料', async () => {
  await seedRows([{ ...accountRow, rev: 5, value: { balance: 9 } }])
  await saveClassState(db, scope, { seenSeq: 22, appliedSeq: 21 })
  const response = { ...incremental, rows: [{ ...accountRow, rev: 4 }] }
  expect((await reader(connection(response)).readChanges(scope)).kind).toBe('success')
  expect(await listConfirmedRows(db, scope)).toMatchObject([{ rev: 5, value: { balance: 9 } }])
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 21, seenSeq: 22 })
})

it('增量與整班都保留回應未列出的本機列', async () => {
  const row = { entity: 'account', key: { student_id: '測試本機編號' }, rev: 4, value: { balance: 3 } }
  await seedRows([row])
  const sync = reader(connection(incremental, singlePage))
  await sync.readChanges(scope)
  expect(await listConfirmedRows(db, scope)).toContainEqual(expect.objectContaining(row))
  await sync.readFull(scope)
  expect(await listConfirmedRows(db, scope)).toContainEqual(expect.objectContaining(row))
})

it('預估從新的確認列重新套用本機待送操作', async () => {
  await seedRows([{ ...accountRow, rev: 1, value: { balance: 1 } }])
  await createOperations(db, scope, [{ type: '測試加分', payload: { amount: 2 } }], {
    randomUUID: () => '00000000-0000-4000-8000-000000000777', now,
  })
  const projectors = { 測試加分: ({ payload }, readValue) => [{
    entity: accountRow.entity, key: accountRow.key,
    value: { balance: readValue(accountRow.entity, accountRow.key).balance + payload.amount },
  }] }
  expect((await readProjectedRows(db, scope, projectors)).rows[0].value.balance).toBe(3)
  await reader(connection(incremental)).readChanges(scope)
  const { rows } = await readProjectedRows(db, scope, projectors)
  expect(rows.find(row => row.entity === accountRow.entity)).toMatchObject({
    rev: accountRow.rev, value: { balance: accountRow.value.balance + 2 },
  })
})

it.each(['換帳號', '登出'])('讀取途中%s會丟掉回應並保留其他帳號資料', async change => {
  const other = { ...scope, accountId: '另一個測試帳號' }
  await saveLocalLogin(db, { ...login, accountId: other.accountId })
  await seedRows([{ ...accountRow, rev: 1 }], other)
  await saveLocalLogin(db, login)
  const firstReply = deferred()
  const transport = connection(firstReply.promise)
  const read = reader(transport).readFull(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  if (change === '換帳號') await saveLocalLogin(db, { ...login, accountId: other.accountId })
  else await deleteLocalLogin(db)
  firstReply.resolve(state)
  expect(await read).toEqual({ kind: 'account_changed' })
  expect(await listConfirmedRows(db, scope)).toEqual([])
  expect(await getDerivedState(db, scope)).toBeUndefined()
  expect(await transactionRows()).toEqual([])
  expect(await operationRows()).toEqual([])
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 0, seenSeq: 0 })
  expect(await listConfirmedRows(db, other)).toMatchObject([{ rev: 1 }])
})

it('歷史效果依編號更新，發薪與批次整份替換，匯入交易保留空序號', async () => {
  const kept = { ...state.legacy_effects[0], effect_id: '測試保留效果' }
  const imported = { ...state.transactions.items[0], class_seq: null, origin: 'migration', op_id: null }
  const initial = { ...singlePage, legacy_effects: [...state.legacy_effects, kept],
    transactions: { items: [imported], next: null } }
  const changed = { ...incremental.legacy_effects[0], status: '測試已更新' }
  const sync = reader(connection(initial, { ...incremental, legacy_effects: [changed], transactions: [], payroll: [], agent_batches: [] }))
  await sync.readFull(scope)
  await sync.readChanges(scope)
  expect(await getDerivedState(db, scope)).toMatchObject({ legacy_effects: [changed, kept], payroll: [], agent_batches: [] })
  expect(await transactionRows()).toMatchObject([imported])
})

it.each(['整班', '增量退回整班'])('%s移除後端未再回傳的歷史效果', async mode => {
  const isFallback = mode === '增量退回整班'
  const replacement = { ...(isFallback ? full : state), class_seq: state.class_seq + 1, legacy_effects: [] }
  const sync = reader(connection(singlePage, replacement, ...pages))
  await sync.readFull(scope)
  expect((await getDerivedState(db, scope)).legacy_effects).not.toHaveLength(0)
  const result = await (isFallback ? sync.readChanges(scope) : sync.readFull(scope))
  expect(result).toMatchObject({ kind: 'success', mode: 'full' })
  expect((await getDerivedState(db, scope)).legacy_effects).toEqual([])
})

it('增量退回整班時等串流完成才記首個回應的讀取同步序號', async () => {
  const prior = 3
  await saveClassState(db, scope, { appliedSeq: prior, readSyncedSeq: prior })
  const finalPage = deferred()
  const transport = connection(full, transactionPage, finalPage.promise)
  const read = reader(transport).readChanges(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(3))
  const during = await getClassState(db, scope)
  finalPage.resolve({ ...operationPage, class_seq: full.class_seq + 2 })
  expect(await read).toMatchObject({ kind: 'success', mode: 'full' })
  expect(during.readSyncedSeq).toBe(prior)
  expect(await getClassState(db, scope)).toMatchObject({
    appliedSeq: full.class_seq, readSyncedSeq: full.class_seq, seenSeq: full.class_seq + 2,
  })
})

it('較舊的晚到回應不能覆寫衍生資料，已套用序號較高也不能阻擋有效讀取', async () => {
  await saveClassState(db, scope, { appliedSeq: state.class_seq + 2 })
  const old = deferred()
  const fresh = { ...incremental, class_seq: state.class_seq + 1 }
  const transport = connection(old.promise, fresh)
  const sync = reader(transport)
  const oldRead = sync.readFull(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  const freshResult = await sync.readChanges(scope)
  old.resolve({ ...singlePage, legacy_effects: [], payroll: [], agent_batches: [] })
  expect(await oldRead).toMatchObject({ kind: 'success' })
  expect(freshResult).toMatchObject({ kind: 'success' })
  expect(await getDerivedState(db, scope)).toMatchObject({
    class_seq: fresh.class_seq, legacy_effects: fresh.legacy_effects,
    payroll: fresh.payroll, agent_batches: fresh.agent_batches,
  })
  expect((await getClassState(db, scope)).readSyncedSeq).toBe(fresh.class_seq)
})

it.each([
  ['非 JSON', { kind: 'http', status: 200, bodyText: '測試：非 JSON' }],
  ['缺少序號', { ...state, class_seq: undefined }],
  ['列形狀錯誤', { ...state, rows: {} }],
  ['列鍵錯誤', { ...state, rows: [{ ...accountRow, key: {} }] }],
  ['串流首批錯誤', { ...state, operations: [] }],
])('%s時拒絕整個回應', async (_name, response) => {
  expect(await reader(connection(response)).readFull(scope)).toEqual({ kind: 'invalid_response' })
  expect(await listConfirmedRows(db, scope)).toEqual([])
  expect(await transactionRows()).toEqual([])
  expect(await operationRows()).toEqual([])
  expect(await getDerivedState(db, scope)).toBeUndefined()
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 0, seenSeq: 0 })
})

it('拒絕重複游標、錯送的串流及超過上限的頁數', async () => {
  for (const [transport, options, count] of [
    [connection(state, { ...transactionPage, next: state.transactions.next }), {}, 2],
    [connection(state, operationPage), {}, 2],
    [connection(state, transactionPage), { maxCursorPages: 1 }, 2],
  ]) {
    expect(await reader(transport, options).readFull(scope)).toEqual({ kind: 'invalid_response' })
    expect(transport.send).toHaveBeenCalledTimes(count)
    expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 0 })
  }
})

it('逐字使用當下權杖，更新後下一頁用新權杖，沒權杖不發送', async () => {
  const token = '  另一段測試假權杖  '
  const page = deferred()
  const transport = connection(state, page.promise, operationPage)
  const sync = reader(transport)
  const read = sync.readFull(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(2))
  await saveLocalLogin(db, { ...login, token })
  page.resolve(transactionPage)
  expect((await read).kind).toBe('success')
  expect(transport.send.mock.calls.map(([request]) => request.token)).toEqual([login.token, login.token, token])
  await saveLocalLogin(db, { accountId: scope.accountId })
  expect(await sync.readFull(scope)).toEqual({ kind: 'login_required' })
  await deleteLocalLogin(db)
  expect(await sync.readFull(scope)).toEqual({ kind: 'login_required' })
  expect(transport.send).toHaveBeenCalledTimes(3)
})

it('依學生時間及班級序號排序並隔離班級', async () => {
  const [sample] = state.transactions.items
  const early = { ...sample, transaction_id: '測試早', occurred_at: '2026-11-21T08:00:00.000Z' }
  const late = { ...sample, transaction_id: '測試晚', occurred_at: '2026-11-21T09:00:00.000Z' }
  const otherStudent = { ...sample, student_id: '另一位測試學生' }
  const op = state.operations.items[0]
  const earlierOp = { ...op, op_id: '測試早操作', class_seq: op.class_seq - 1 }
  const response = { ...singlePage, transactions: { items: [late, otherStudent, early], next: null },
    operations: { items: [op, earlierOp], next: null } }
  const sync = reader(connection(singlePage, response))
  await sync.readFull({ ...scope, classId: '另一個測試班級' })
  await sync.readFull(scope)
  expect(await transactionRows()).toMatchObject([early, late])
  expect(await operationRows()).toMatchObject([earlierOp, op])
})
