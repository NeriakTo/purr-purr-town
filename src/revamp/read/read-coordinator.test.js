import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReadCoordinator } from './read-coordinator.js'
import { createReadSync } from './read-sync.js'
import { listReadOperations, listStudentTransactions } from './read-queries.js'
import { applyReceiptInTransaction, listConfirmedRows, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import {
  connection, deferred, http, incremental, login, lost, now, operationPage,
  scope, singlePage, state, testDatabase, transactionPage,
} from './read-fixtures.test-helper.js'
import { getClassState, saveClassState, runStorageTransaction, requestResult } from '../storage/queue-storage.js'

let db
let coordinator
beforeEach(async () => { db = await testDatabase() })
afterEach(async () => {
  await coordinator?.stop()
  coordinator = undefined
  db.close()
})

function fakeClock() {
  let time = now()
  const timers = new Map()
  return {
    now: () => time,
    setTimeout: (callback, delay) => {
      const id = Symbol()
      timers.set(id, { callback, at: time + delay })
      return id
    },
    clearTimeout: id => timers.delete(id),
    advance: delay => {
      time += delay
      for (const [id, timer] of timers) {
        if (time < timer.at) continue
        timers.delete(id)
        timer.callback()
      }
    },
  }
}

function setup(transport, options) {
  const clock = fakeClock()
  coordinator = createReadCoordinator({ db, transport, ...clock, ...options })
  coordinator.start()
  return clock
}

function waitStatus(target, status) {
  return vi.waitFor(() => expect(coordinator.getState(target).status).toBe(status))
}

it('同班連續三次要求只補讀一次，另一班可並行', async () => {
  const first = deferred()
  const other = { ...scope, classId: '另一個測試班級' }
  const transport = connection(first.promise, singlePage, incremental)
  setup(transport)
  coordinator.requestRead(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))
  for (let i = 0; i < 3; i++) coordinator.requestRead(scope)
  coordinator.requestRead(other)
  await waitStatus(other, 'idle')
  expect(transport.send).toHaveBeenCalledTimes(2)
  first.resolve(singlePage)
  await waitStatus(scope, 'idle')
  expect(transport.send.mock.calls.map(([request]) => [request.path, JSON.parse(request.bodyText).class_id])).toEqual([
    ['/api/v2/read/state', scope.classId], ['/api/v2/read/state', other.classId], ['/api/v2/read/changes', scope.classId],
  ])
})

it('已有增量讀取時仍執行較晚收到的整班狀態補讀，後續回到增量', async () => {
  await saveClassState(db, scope, { readSyncedSeq: 3 })
  const first = deferred()
  const transport = connection(first.promise, singlePage, incremental)
  setup(transport)
  coordinator.requestRead(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1))

  coordinator.requestRead(scope)
  coordinator.requestRead({ ...scope, fullClassStatus: true })
  first.resolve(incremental)
  await waitStatus(scope, 'idle')
  coordinator.requestRead(scope)
  await waitStatus(scope, 'idle')

  expect(transport.send.mock.calls.map(([request]) => request.path)).toEqual([
    '/api/v2/read/changes', '/api/v2/read/state', '/api/v2/read/changes',
  ])
})

it.each([3, 5])('跳號通知使用本機當下的讀取同步序號 %i', async appliedSeq => {
  await saveClassState(db, scope, { seenSeq: 20, appliedSeq, readSyncedSeq: appliedSeq })
  const transport = connection(incremental)
  setup(transport)
  coordinator.onReadNeeded({ ...scope, readSinceSeq: 3 })
  await waitStatus(scope, 'idle')
  expect(JSON.parse(transport.send.mock.calls[0][0].bodyText).since_seq).toBe(appliedSeq)
})

it.each([{}, { readSyncedSeq: 0 }])('收據先到時首讀整班，再從整班水位補回收據的串流 %#', async previous => {
  const n = singlePage.class_seq
  const row = incremental.rows[0]
  const operations = [n + 1, n + 2].map(class_seq => ({ class_seq, op_id: `測試操作-${class_seq}` }))
  const transaction = { ...state.transactions.items[0], transaction_id: '測試補回交易', class_seq: n + 1 }
  const changes = {
    ...incremental, class_seq: n + 2, operations, transactions: [transaction],
    rows: [{ ...row, rev: row.rev + 1 }],
  }
  const transport = connection(singlePage, changes, changes)
  const applyReceipt = (class_seq, rev) => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
    applyReceiptInTransaction(tx, scope, {
      status: 'committed', class_seq, changes: [{ ...row, prev_rev: rev - 1, rev, value: { balance: rev } }],
    }))
  await saveClassState(db, scope, { ...previous, appliedSeq: n - 1, createOpId: '測試建班操作' })
  await applyReceipt(n, row.rev)
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: n })

  setup(transport)
  coordinator.requestRead(scope)
  await waitStatus(scope, 'idle')
  expect(transport.send.mock.calls[0][0].path).toBe('/api/v2/read/state')
  expect(await getClassState(db, scope)).toMatchObject({ readSyncedSeq: n, createOpId: '測試建班操作' })

  await applyReceipt(n + 1, row.rev + 1)
  await applyReceipt(n + 2, row.rev + 2)
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: n + 2, readSyncedSeq: n })
  coordinator.requestRead(scope)
  await waitStatus(scope, 'idle')
  const [request] = transport.send.mock.calls[1]
  expect(request.path).toBe('/api/v2/read/changes')
  expect(JSON.parse(request.bodyText).since_seq).toBe(n)
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: n + 2, readSyncedSeq: n + 2 })

  coordinator.requestRead(scope)
  await waitStatus(scope, 'idle')
  expect(JSON.parse(transport.send.mock.calls[2][0].bodyText).since_seq).toBe(n + 2)
  expect(await listReadOperations(db, scope)).toHaveLength(singlePage.operations.items.length + 2)
  expect((await listReadOperations(db, scope)).slice(-2)).toMatchObject(operations)
  expect((await listStudentTransactions(db, scope, transaction.student_id))
    .filter(item => item.transaction_id === transaction.transaction_id)).toMatchObject([transaction])
  expect(await listConfirmedRows(db, scope)).toContainEqual(expect.objectContaining({
    entity: row.entity, key: row.key, rev: row.rev + 2, value: expect.objectContaining({ balance: row.rev + 2 }),
  }))
})

it('退避期間的重讀要求由到期的重試一併處理', async () => {
  const transport = connection(lost, singlePage, incremental)
  const clock = setup(transport)
  coordinator.requestRead(scope)
  await waitStatus(scope, 'backoff')
  coordinator.requestRead(scope)
  coordinator.requestRead(scope)
  clock.advance(1999)
  expect(transport.send).toHaveBeenCalledTimes(1)
  clock.advance(1)
  await waitStatus(scope, 'idle')
  expect(transport.send).toHaveBeenCalledTimes(2)
})

it('遺失及限流按各自期限重試', async () => {
  const transport = connection(lost, http({ error: { code: 'RATE_LIMITED', retry_after: 30 } }, 429), singlePage)
  const onStateChange = vi.fn()
  const clock = setup(transport, { onStateChange })
  coordinator.requestRead(scope)
  await waitStatus(scope, 'backoff')
  expect(coordinator.getState(scope)).toMatchObject({ retryAt: now() + 2000 })
  clock.advance(1999)
  await Promise.resolve()
  expect(transport.send).toHaveBeenCalledTimes(1)
  clock.advance(1)
  await vi.waitFor(() => expect(coordinator.getState(scope)).toMatchObject({
    status: 'backoff', result: { kind: 'rate_limited', retryAfterSeconds: 30 },
  }))
  clock.advance(29999)
  await Promise.resolve()
  expect(transport.send).toHaveBeenCalledTimes(2)
  clock.advance(1)
  await waitStatus(scope, 'idle')
  expect(transport.send).toHaveBeenCalledTimes(3)
  expect(onStateChange.mock.calls.map(([state]) => state.status)).toEqual([
    'reading', 'backoff', 'reading', 'backoff', 'reading', 'idle',
  ])
})

it.each([
  ['AUTH_EXPIRED', http({ error: { code: 'AUTH_EXPIRED' } }, 401), 'login_required'],
  ['RELAY_FORBIDDEN', { kind: 'gas_error', via: 'gas', code: 'RELAY_FORBIDDEN' }, 'relay_pass_required'],
  ['CLASS_FORBIDDEN', http({ error: { code: 'CLASS_FORBIDDEN' } }, 403), 'class_forbidden'],
])('%s 暫停至喚醒，不被定時或重複要求解除', async (_code, response, kind) => {
  const transport = connection(response, singlePage)
  const clock = setup(transport, { pollIntervalMs: 1000 })
  coordinator.requestRead(scope)
  await waitStatus(scope, 'paused')
  expect(coordinator.getState(scope).result).toEqual({ kind })
  coordinator.requestRead(scope)
  clock.advance(600000)
  await Promise.resolve()
  expect(transport.send).toHaveBeenCalledTimes(1)
  coordinator.wake(scope)
  await waitStatus(scope, 'idle')
  expect(transport.send).toHaveBeenCalledTimes(2)
})

it.each([
  http({ error: { code: 'SERVER_BUSY' } }, 503),
  http({ error: { code: 'INTERNAL_ERROR' } }, 500),
  { kind: 'gas_error', via: 'gas', code: 'UPSTREAM_UNREACHABLE' },
])('暫時後端或轉送故障可重試 %#', async response => {
  const transport = connection(response, singlePage)
  const clock = setup(transport)
  coordinator.requestRead(scope)
  await waitStatus(scope, 'backoff')
  clock.advance(2000)
  await waitStatus(scope, 'idle')
  expect(transport.send).toHaveBeenCalledTimes(2)
})

it('定時重讀只在設定後生效，停止會取消待跑計時', async () => {
  const transport = connection(singlePage, incremental)
  const clock = setup(transport, { pollIntervalMs: 3000 })
  coordinator.requestRead(scope)
  await waitStatus(scope, 'idle')
  clock.advance(2999)
  expect(transport.send).toHaveBeenCalledTimes(1)
  clock.advance(1)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(2))
  await coordinator.stop()
  clock.advance(3000)
  expect(transport.send).toHaveBeenCalledTimes(2)
})

it('停止時丟掉晚到的游標頁，也不再請求後續頁', async () => {
  const page = deferred()
  const transport = connection(state, page.promise, operationPage)
  const onDataUpdated = vi.fn()
  setup(transport, { onDataUpdated })
  coordinator.requestRead(scope)
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledTimes(2))
  const stop = coordinator.stop()
  page.resolve(transactionPage)
  await stop
  expect(transport.send).toHaveBeenCalledTimes(2)
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 0, seenSeq: state.class_seq })
  expect(await listStudentTransactions(db, scope, state.transactions.items[0].student_id)).toHaveLength(1)
  expect(onDataUpdated).not.toHaveBeenCalled()
})

it('錯誤內容與登入資訊不進通知、狀態或班級資料', async () => {
  const relayPass = '測試假通行碼'
  const transport = connection(singlePage, http({ error: { code: login.token, message: relayPass } }, 400))
  transport.send.mockRejectedValueOnce(new Error(login.token + relayPass))
  const onStateChange = vi.fn()
  const onDataUpdated = vi.fn()
  const clock = setup(transport, { onStateChange, onDataUpdated })
  coordinator.requestRead({ ...scope, token: login.token, relayPass })
  await waitStatus(scope, 'backoff')
  clock.advance(2000)
  await waitStatus(scope, 'idle')
  coordinator.requestRead(scope)
  await waitStatus(scope, 'idle')
  const snapshots = await runStorageTransaction(db,
    ['confirmedRows', 'readOperations', 'readTransactions', 'derivedState'], 'readonly',
    tx => Promise.all([...tx.objectStoreNames].map(name => requestResult(tx.objectStore(name).getAll()))))
  const output = JSON.stringify([onStateChange.mock.calls, onDataUpdated.mock.calls,
    coordinator.getState(scope), await getClassState(db, scope), snapshots])
  expect(output).not.toContain(login.token)
  expect(output).not.toContain(relayPass)
  db.close()
  expect(await createReadSync({ db, transport, now }).readFull(scope)).toEqual({ kind: 'storage_error' })
})
