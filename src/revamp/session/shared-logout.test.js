import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, expect, it, vi } from 'vitest'
import { logout } from './session.js'
import { createReadSync } from '../read/read-sync.js'
import cancelSample from '../../../docs/revamp/frontend-queue/samples/cancel-new.json'
import lookupSample from '../../../docs/revamp/frontend-queue/samples/lookup.json'
import { sendCancellation } from '../sender/cancellation.js'
import { lookupOperations } from '../sender/lookup.js'
import { createReadCoordinator } from '../read/read-coordinator.js'
import { createAppStore } from '../app/app-store.js'
import { countUnfinishedClassData } from '../storage/queue-storage.js'
import {
  CLASS_DATA_STORES, createOperations, getAccountSetting, getDeviceSetting, getLocalLogin, listOperations,
  openQueueDatabase, requestResult, runStorageTransaction, saveAccountSetting, saveDeviceSetting, saveLocalLogin,
} from '../storage/queue-storage.js'

const scope = { accountId: '測試01', classId: '測試班01' }
const other = { accountId: '測試02', classId: '測試班02' }
const login = { accountId: scope.accountId, token: 'a'.repeat(64), loggedInAt: 1 }
const operationId = '00000000-0000-4000-8000-000000000001'
let db
let send

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, login)
  send = vi.fn().mockResolvedValue({ kind: 'lost' })
})

const logOut = (expected = login, onCommitted) => logout({ db, transport: { send } }, { expected, onCommitted })

function put(store, records) {
  return runStorageTransaction(db, store, 'readwrite', tx => Promise.all(records.map(record =>
    requestResult(tx.objectStore(store).put(record)))))
}

function counts() {
  return runStorageTransaction(db, CLASS_DATA_STORES, 'readonly', tx => Promise.all(CLASS_DATA_STORES.map(name =>
    requestResult(tx.objectStore(name).count()))))
}

const draft = (draftId, value, where = other) => ({ ...where, draftId, draft: value })
const resultRow = { operation: { op_id: operationId, payload: { correction_id: '測試01' } },
  original: { kind: 'committed', receipt: { result: { noop: false } } } }

it('零筆同交易清所有帳班及登入，遠端只在本機定案後使用舊權杖', async () => {
  await saveDeviceSetting(db, '測試01', true)
  await saveAccountSetting(db, scope.accountId, 'teacherPin', { status: 'unset' })
  const rows = [
    ['classState', {}], ['queueCounters', { lastSeq: 42 }], ['queuedTargets', { entity: 'task', entityKey: '{}', client_seq: 1 }],
    ['checkInHistory', {}], ['confirmedRows', { entity: 'task', entityKey: '{}' }],
    ['readOperations', { op_id: operationId }], ['readTransactions', { transaction_id: '測試01' }], ['derivedState', {}],
  ]
  for (const [store, value] of rows) await put(store, [{ ...scope, ...value }, { ...other, ...value }])
  await put('checkInDrafts', [
    draft('task-overview-restore', {}), draft('village-history-restore', []),
    draft('correction-results', [{ id: '測試01', rows: [resultRow] }]),
    draft('village-history-resolutions', [{ task: '測試01', student: '測試01', resolution: '測試01', update: '測試02' }]),
    draft(JSON.stringify(['comment-suggestion', '測試01', '測試02', '測試03']), {
      kind: 'comment-suggestion', studentId: '測試01', semester: '測試02', requestId: '測試03', operationId,
    }),
  ])
  const committed = vi.fn()
  await logOut(login, committed)
  expect(committed).toHaveBeenCalledOnce()
  expect(await getLocalLogin(db)).toBeUndefined()
  expect(await counts()).toEqual(CLASS_DATA_STORES.map(() => 0))
  expect(await getDeviceSetting(db, '測試01')).toBe(true)
  expect(await getAccountSetting(db, scope.accountId, 'teacherPin')).toEqual({ status: 'unset' })
  expect(send.mock.calls).toEqual([[{ path: '/api/v2/auth/logout', token: login.token, bodyText: '{}' }]])
  expect(committed.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0])
})

it.each(['queued', 'sending', 'paused', 'cancelling'])('異帳 %s 保留原操作、順序和相依', async status => {
  const operation = { ...other, status, op_id: operationId, client_seq: 3, expect: { rev: 7 }, nextAttemptAt: 10 }
  await put('queuedOps', [operation])
  await logOut()
  expect(await listOperations(db, other)).toEqual([operation])
  expect(await getLocalLogin(db)).toBeUndefined()
})

it.each([
  ['未知舊草稿', draft('測試01', { legacy: true })],
  ['點收草稿', draft(JSON.stringify(['teacher-checkin', '測試01']), { taskId: '測試01', generation: '測試01' })],
  ['作廢復原', draft('task-overview-restore', { [operationId]: '測試01' })],
  ['歷史復原', draft('village-history-restore', [{ op_id: operationId }])],
  ['訂正待自動復原', draft('correction-results', [{ id: '測試01', rows: [{ ...resultRow, abandonRequested: true }] }])],
])('%s 單獨阻止清除', async (_name, record) => {
  await put('checkInDrafts', [record])
  await logOut()
  expect((await counts())[CLASS_DATA_STORES.indexOf('checkInDrafts')]).toBe(1)
})

it('同時登出只提交一次，舊會話的寫入與再登出不能碰同帳新會話', async () => {
  const app = createAppStore({ openDatabase: async () => db })
  await app.start()
  app.setCurrentClass(scope)
  const oldClass = app.getCurrentClass()
  await Promise.all([logOut(), logOut()])
  expect(send).toHaveBeenCalledOnce()
  const next = { ...login, loggedInAt: 2, workspaceId: '測試02' }
  await saveLocalLogin(db, next)
  await expect(createOperations(db, oldClass, [{ type: '測試', payload: {} }])).rejects.toMatchObject({ code: 'STALE_LOGIN' })
  await logOut()
  expect(await getLocalLogin(db)).toEqual(next)
  expect(send).toHaveBeenCalledOnce()
})

it('登出後同帳重登，晚到的整班讀取不能重建班級', async () => {
  const gate = Promise.withResolvers()
  const response = Promise.withResolvers()
  const sync = createReadSync({ db, now: Date.now, transport: { send() {
    gate.resolve()
    return response.promise
  } } })
  const reading = sync.readFull(scope)
  await gate.promise
  await logOut()
  await saveLocalLogin(db, { ...login, loggedInAt: 2, workspaceId: '測試02' })
  response.resolve({ kind: 'http', status: 200, bodyText: JSON.stringify({
    class_seq: 3, rows: [], transactions: { items: [], next: null }, operations: { items: [], next: null },
    legacy_effects: [], payroll: [], agent_batches: [],
  }) })
  expect(await reading).toEqual({ kind: 'account_changed' })
  expect(await counts()).toEqual(CLASS_DATA_STORES.map(() => 0))
})

it('舊頁排定的補讀不會借用同帳新登入的權杖', async () => {
  const app = createAppStore({ openDatabase: async () => db })
  await app.start()
  app.setCurrentClass(scope)
  const result = Promise.withResolvers()
  const transport = { send: vi.fn().mockResolvedValue({ kind: 'lost' }) }
  const read = createReadCoordinator({ db, transport, now: Date.now, setTimeout, clearTimeout, onStateChange(state) {
    if (state.result) result.resolve(state.result)
  } })
  read.requestRead(app.getCurrentClass())
  await logOut()
  await saveLocalLogin(db, { ...login, loggedInAt: 2, workspaceId: '測試02' })
  read.start()
  expect(await result.promise).toEqual({ kind: 'account_changed' })
  expect(transport.send).not.toHaveBeenCalled()
  await read.stop()
})

it.each(['查詢', '放棄'])('同帳快重登後忽略晚到%s收據，新會話只結算一次', async kind => {
  const cancel = kind === '放棄'
  await put('queuedOps', [{
    ...scope, op_id: operationId, client_seq: 1, type: 'submission.set_status',
    status: cancel ? 'cancelling' : 'queued', nextAttemptAt: 0, cancelSource: 'teacher',
  }])
  const gate = Promise.withResolvers()
  const response = Promise.withResolvers()
  const context = { db, clock: { now: Date.now },
    transport: { send: vi.fn(request => {
      gate.resolve(request)
      return response.promise
    }) },
    receiptApplier: { stores: [], applyReceipt: vi.fn() },
    onSettled: vi.fn(),
  }
  const signal = new AbortController().signal
  const deliver = () => cancel ? sendCancellation(context, scope, operationId, signal)
    : lookupOperations(context, scope, [operationId])
  const pending = deliver()
  const originalRequest = await gate.promise
  const retained = await listOperations(db, scope)
  await logOut()
  const next = { ...login, loggedInAt: 2, workspaceId: '測試02' }
  await saveLocalLogin(db, next)
  const body = cancel ? { ...cancelSample, receipt: { ...cancelSample.receipt, op_id: operationId } }
    : { ...lookupSample, results: [{ ...lookupSample.results[1], op_id: operationId }] }
  response.resolve({ kind: 'http', status: 200, bodyText: JSON.stringify(body) })
  if (cancel) await expect(pending).rejects.toMatchObject({ code: 'STALE_LOGIN' })
  else expect(await pending).toMatchObject({ kind: 'account_mismatch', results: [] })
  expect(context.onSettled).not.toHaveBeenCalled()
  expect(await listOperations(db, scope)).toEqual(retained)
  expect(await getLocalLogin(db)).toEqual(next)
  await deliver()
  expect(context.transport.send.mock.calls).toEqual([[originalRequest], [originalRequest]])
  expect(await listOperations(db, scope)).toEqual([])
  await deliver()
  expect(context.transport.send).toHaveBeenCalledTimes(2)
})

it.each(['早到', '晚到'])('%s 班務交易決定保留，晚到寫入整筆失敗', async order => {
  const write = () => createOperations(db, { ...scope, login }, [{ type: '測試', payload: {} }], { randomUUID: () => operationId })
  const first = order === '早到' ? write() : logOut()
  const second = order === '早到' ? logOut() : write()
  if (order === '晚到') {
    await expect(second).rejects.toMatchObject({ code: 'LOGIN_REQUIRED' })
    expect(await listOperations(db, scope)).toEqual([])
  } else {
    await second
    const created = await first
    expect(await listOperations(db, scope)).toEqual(created)
  }
  await first
  expect(await getLocalLogin(db)).toBeUndefined()
})

it('本機交易回滾保留登入與班級資料，移除故障後可重試', async () => {
  await put('classState', [scope])
  const original = db.transaction.bind(db)
  const injected = vi.spyOn(db, 'transaction').mockImplementation((stores, ...options) => {
    const tx = original(stores, ...options)
    if (Array.isArray(stores) && stores.includes('checkInDrafts')) {
      const objectStore = tx.objectStore.bind(tx)
      vi.spyOn(tx, 'objectStore').mockImplementation(name => {
        const store = objectStore(name)
        if (name === 'localLogin') {
          const remove = store.delete.bind(store)
          vi.spyOn(store, 'delete').mockImplementation(key => {
            const result = remove(key)
            result.addEventListener('success', () => tx.abort(), { once: true })
            return result
          })
        }
        return store
      })
    }
    return tx
  })
  try {
    await expect(logOut()).rejects.toBeDefined()
    expect(await getLocalLogin(db)).toEqual(login)
    expect((await counts())[0]).toBe(1)
    expect(send).not.toHaveBeenCalled()
  } finally {
    injected.mockRestore()
  }
  await logOut()
  expect(await getLocalLogin(db)).toBeUndefined()
  expect(send).toHaveBeenCalledOnce()
})

it('失權與其他需要處理按原項目計數，同帳班復原依操作 ID 去重', async () => {
  await put('needsAttention', [
    { ...scope, op_id: operationId, reason: 'CANCEL_CLASS_FORBIDDEN' },
    { ...scope, op_id: '測試02', reason: 'STALE_STATE' },
  ])
  await put('checkInDrafts', [draft('village-history-restore', [{ op_id: operationId }], scope),
    draft('task-overview-restore', { [operationId]: '測試01' })])
  const count = options => runStorageTransaction(db, ['queuedOps', 'needsAttention', 'checkInDrafts'], 'readonly',
    tx => countUnfinishedClassData(tx, options))
  expect(await count(scope)).toBe(2)
  expect(await count(other)).toBe(1)
  expect(await count({ all: true })).toBe(3)
  await expect(count({ accountId: scope.accountId })).rejects.toThrow()
  await logOut()
  expect((await counts())[CLASS_DATA_STORES.indexOf('needsAttention')]).toBe(2)
})


it.each(['rows', 'outstanding'])('點收歷史 %s 單獨保留待自動復原的原筆', async field => {
  const row = { opId: operationId, taskId: '測試作業', abandonRequested: true, original: { phase: 'committed' } }
  const record = { ...other, taskId: row.taskId, rows: [], [field]: [row] }
  await put('checkInHistory', [record])
  const count = options => runStorageTransaction(db, CLASS_DATA_STORES, 'readonly',
    tx => countUnfinishedClassData(tx, options))
  expect(await count({ all: true })).toBe(1)
  expect(await count(other)).toBe(1)
  expect(await count(scope)).toBe(0)
  expect(await logOut()).toBe(true)
  expect(await getLocalLogin(db)).toBeUndefined()
  expect(await runStorageTransaction(db, 'checkInHistory', 'readonly',
    tx => requestResult(tx.objectStore('checkInHistory').getAll()))).toEqual([record])
})

it('點收歷史已有復原操作時只計一次待送', async () => {
  const undoId = '00000000-0000-4000-8000-000000000002'
  await put('checkInHistory', [{ ...scope, rows: [{
    opId: operationId, abandonRequested: true, original: { phase: 'committed' },
    undo: { opId: undoId, phase: 'queued' },
  }] }])
  await put('queuedOps', [{ ...scope, op_id: undoId, client_seq: 1, status: 'queued',
    type: 'op.undo', payload: { target_op_id: operationId } }])
  const count = options => runStorageTransaction(db, CLASS_DATA_STORES, 'readonly',
    tx => countUnfinishedClassData(tx, options))
  expect(await count({ all: true })).toBe(1)
  expect(await count(scope)).toBe(1)
})

it('登出先退出本機畫面，等舊權杖請求結束才回傳', async () => {
  const app = createAppStore({ openDatabase: async () => db })
  await app.start()
  app.setCurrentClass(scope)
  const remote = Promise.withResolvers()
  const sent = Promise.withResolvers()
  send.mockImplementation(request => {
    sent.resolve(request)
    return remote.promise
  })
  const finished = vi.fn()
  const pending = logOut(login, current => app.finishLogout(current)).then(finished)
  try {
    expect(await sent.promise).toMatchObject({ path: '/api/v2/auth/logout', token: login.token })
    expect(app.getState()).toMatchObject({ login: null, scope: null })
    expect(finished).not.toHaveBeenCalled()
    expect(await getLocalLogin(db)).toBeUndefined()
    const next = { ...login, token: 'b'.repeat(64), workspaceId: '新工作階段' }
    await saveLocalLogin(db, next)
    await app.notifyDataChanged()
    remote.resolve({ kind: 'http', status: 401, bodyText: '{}' })
    await pending
    expect(finished).toHaveBeenCalledExactlyOnceWith(true)
    expect(await getLocalLogin(db)).toEqual(next)
    expect(app.getState().login).toEqual(next)
    expect(send).toHaveBeenCalledOnce()
  } finally {
    remote.resolve({ kind: 'lost' })
    await pending
  }
})
