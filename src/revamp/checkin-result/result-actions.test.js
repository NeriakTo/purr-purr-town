import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { scope, setupQueue } from '../ops/ledger-test-support.js'
import { storeCursorRead } from '../read/read-storage.js'
import { registerSettlementObserver, writeReceipts } from '../sender/sender-storage.js'
import { deleteNeedsAttention, listOperationsInTransaction, runStorageTransaction, saveClassState, saveLocalLogin,
  saveNeedsAttention } from '../storage/queue-storage.js'
import { confirmCheckinResult, queueAutomaticCheckinUndos } from './result-actions.js'
import { buildCheckinResult, planResultConfirmation } from './result-model.js'
import { getHistory, HISTORY_STORE, observeCheckinSettlement, readCheckinHistory, saveCheckinHistory } from './result-storage.js'

const queue = setupQueue()
const taskId = '作業樣本'
const applier = {
  stores: RECEIPT_APPLY_STORES,
  applyReceipt: async () => ({ sequence: 'next' }),
  observeSubmitSequence: async () => {},
}
const runtime = { wake: vi.fn() }

beforeEach(() => {
  runtime.operationOptions = queue.options
  runtime.wake.mockClear()
  registerSettlementObserver({ stores: [HISTORY_STORE], onSettlement: observeCheckinSettlement })
})
afterEach(() => registerSettlementObserver())

function seed(...operations) {
  return seedTask(taskId, ...operations)
}

function seedTask(taskId, ...operations) {
  return runStorageTransaction(queue.db, [HISTORY_STORE, 'queuedOps'], 'readwrite', async tx => {
    const queueRows = await listOperationsInTransaction(tx, scope)
    const originals = operations.map(id => queueRows.find(row => row.op_id === id))
    return saveCheckinHistory(tx, scope, {
      taskId, date: '2026-11-28', title: taskId, penalty: { amount: 20 },
      people: originals.map(({ payload }, index) => ({ id: payload.student_id, seat: index + 1, name: '村民', status: 'pending' })),
    }, originals)
  })
}

async function original(studentId, task = taskId) {
  return (await queue.create('submission.set_status', { task_id: task, student_id: studentId, status: 'missing' })).operation.op_id
}

function settle(opId, status, fields = {}) {
  const result = { noop: true, transactions: [], effects_added: [], effects_reversed: [] }
  const receipt = { op_id: opId, status, result, changes: [], ...fields }
  const code = receipt.code ?? 'OK'
  const type = status !== 'rejected' ? 'remove' : code === 'ALREADY_UNDONE' ? 'remove_and_read' : 'needs_attention'
  return writeReceipts(queue.db, scope, { actions: [{ op_id: opId, type, receipt, code }] }, applier, Date.now)
}

async function confirmation() {
  const snapshot = await readCheckinHistory(queue.db, scope)
  return { roundId: snapshot.round.roundId, plan: planResultConfirmation(buildCheckinResult(snapshot.round, snapshot)) }
}
const confirm = (selection) => confirmCheckinResult(queue.db, scope, selection, runtime)

it('完成時只展開當輪有拒絕紀錄的結果，其他輪的拒絕與當輪待送維持收起', async () => {
  const { revealCheckinHistoryWithAttention, setCheckinHistoryVisibility } = await import('./result-storage.js')
  const earlier = await original('1', '測試作業1')
  await seedTask('測試作業1', earlier)
  await settle(earlier, 'rejected', { code: 'STALE_STATE' })
  const first = await original('1')
  const second = await original('2')
  await seed(first, second)
  await setCheckinHistoryVisibility(queue.db, scope, first, true)
  const read = () => readCheckinHistory(queue.db, scope, { roundId: first })
  await revealCheckinHistoryWithAttention(queue.db, scope, earlier)
  await revealCheckinHistoryWithAttention(queue.db, scope, first)
  expect((await read()).round.hidden).toBe(true)
  expect((await readCheckinHistory(queue.db, scope, { roundId: earlier })).round.hidden).toBe(true)
  await settle(first, 'rejected', { code: 'STALE_STATE' })
  await revealCheckinHistoryWithAttention(queue.db, scope, first)
  const statement = await read()
  expect(statement.round.hidden).toBe(false)
  expect(buildCheckinResult(statement.round, statement).buckets).toMatchObject({ attention: 0, failed: 1, pending: 1 })
})

it('本輪寫入失敗，混合復原的新增及放棄全部回滾，原筆仍可重試', async () => {
  const first = await original('1')
  const second = await original('2')
  await seed(first, second)
  await settle(first, 'committed')
  const selection = await confirmation()
  expect(selection.plan).toEqual({ restore: [first], abandon: [second], uncommitted: [] })
  const insert = IDBObjectStore.prototype.put
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (value) {
    if (this.name === HISTORY_STORE) {
      const request = insert.call(this, value)
      request.addEventListener('success', () => this.transaction.abort())
      return request
    }
    return insert.call(this, value)
  })
  try {
    expect(await confirm(selection)).toBe('failed')
    expect(await queue.list()).toMatchObject([{ op_id: second, status: 'queued' }])
    expect(await confirmation()).toEqual(selection)
    expect(runtime.wake).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
  }
  expect(await confirm(selection)).toBe('updated')
  expect(await queue.list()).toMatchObject([
    { op_id: second, status: 'cancelling' }, { type: 'op.undo', payload: { target_op_id: first } },
  ])
})

it('競態與重讀沿用同一復原編號，原筆放棄時成立也只建一次', async () => {
  const first = await original('1')
  const second = await original('2')
  await seed(first, second)
  await settle(first, 'committed')
  const selection = await confirmation()
  expect((await Promise.all([confirm(selection), confirm(selection)])).sort()).toEqual(['stale', 'updated'])
  const [, undo] = await queue.list()
  await settle(second, 'committed')
  await Promise.all([queueAutomaticCheckinUndos(queue.db, scope.accountId, runtime),
    queueAutomaticCheckinUndos(queue.db, scope.accountId, runtime)])
  const operations = await queue.list()
  expect(operations).toMatchObject([
    { op_id: undo.op_id, payload: { target_op_id: first } },
    { type: 'op.undo', payload: { target_op_id: second } },
  ])
  await settle(undo.op_id, 'rejected', { code: 'ALREADY_UNDONE' })
  await settle(operations[1].op_id, 'committed')
  expect(await confirm(selection)).toBe('stale')
  expect(await queueAutomaticCheckinUndos(queue.db, scope.accountId, runtime)).toBe(false)
  expect(await queue.list()).toEqual([])
  const snapshot = await readCheckinHistory(queue.db, scope)
  expect(buildCheckinResult(snapshot.round, snapshot).buckets).toMatchObject({ undone: 1, pending: 1, attention: 0 })
  await storeCursorRead(queue.db, scope, { stream: 'operations', class_seq: 3,
    items: [{ op_id: '先成立的復原', type: 'op.undo', class_seq: 3, payload: { target_op_id: first } }],
  })
  const refreshed = await readCheckinHistory(queue.db, scope)
  expect(refreshed.round.rows[0].undo).toMatchObject({ phase: 'already-undone', refreshed: true })
  expect(buildCheckinResult(refreshed.round, refreshed).buckets).toMatchObject({ undone: 2, pending: 0, attention: 0 })
})

it('新一輪覆寫前留下的放棄意圖仍會結案，結案交易中止會保留原筆', async () => {
  const first = await original('1')
  await seed(first)
  expect(await confirm(await confirmation())).toBe('updated')
  const next = await original('2')
  await seed(next)
  registerSettlementObserver({ stores: [HISTORY_STORE], async onSettlement(tx, event) {
    await observeCheckinSettlement(tx, event)
    tx.abort()
  } })
  await expect(settle(first, 'committed')).rejects.toThrow()
  expect(await queue.list()).toMatchObject([{ op_id: first, status: 'cancelling' }, { op_id: next }])
  registerSettlementObserver({ stores: [HISTORY_STORE], onSettlement: observeCheckinSettlement })
  await settle(first, 'committed')
  expect(await queueAutomaticCheckinUndos(queue.db, scope.accountId, runtime)).toBe(true)
  expect(await queue.list()).toMatchObject([{ op_id: next }, { type: 'op.undo', payload: { target_op_id: first } }])
  expect((await readCheckinHistory(queue.db, scope)).round.rows.map(row => row.opId)).toEqual([next])
})

it('另一份作業已完成時，前輪自動復原與回滾只更新自己的證據', async () => {
  const otherTask = '測試作業2'
  const first = await original('1')
  await seed(first)
  expect(await confirm(await confirmation())).toBe('updated')
  const next = await original('2')
  await seed(next)
  const other = await original('1', otherTask)
  await seedTask(otherTask, other)
  const read = task => readCheckinHistory(queue.db, scope, { taskId: task })
  const savedOther = () => runStorageTransaction(queue.db, [HISTORY_STORE], 'readonly', async tx =>
    (await getHistory(tx, scope)).find(round => round.taskId === otherTask))
  const untouched = await savedOther()
  registerSettlementObserver({ stores: [HISTORY_STORE], async onSettlement(tx, event) {
    await observeCheckinSettlement(tx, event)
    tx.abort()
  } })
  await expect(settle(first, 'committed')).rejects.toThrow()
  expect(await queue.list()).toMatchObject([{ op_id: first, status: 'cancelling' }, { op_id: next }, { op_id: other }])
  expect((await read(taskId)).round.outstanding).toMatchObject([{ opId: first }])
  registerSettlementObserver({ stores: [HISTORY_STORE], onSettlement: observeCheckinSettlement })
  await settle(first, 'committed')
  expect(await queueAutomaticCheckinUndos(queue.db, scope.accountId, runtime)).toBe(true)
  expect(await queue.list()).toMatchObject([{ op_id: next }, { op_id: other }, { type: 'op.undo', payload: { target_op_id: first } }])
  expect((await read(taskId)).round.outstanding).toEqual([])
  expect(await savedOther()).toEqual(untouched)
})

it('未建成班只標記放棄，結案後原明細仍在', async () => {
  const first = await original('1')
  await seed(first)
  await saveClassState(queue.db, scope, { notCreated: true })
  expect(await confirm(await confirmation())).toBe('updated')
  expect(await queue.list()).toMatchObject([{ op_id: first, status: 'cancelling' }])
  await settle(first, 'cancelled')
  const snapshot = await readCheckinHistory(queue.db, scope)
  expect(snapshot.round.rows).toMatchObject([{ opId: first, original: { phase: 'cancelled' } }])
  expect(await queue.list()).toEqual([])
})

it('金額只採結案實額，缺少證據收起合計', async () => {
  const first = await original('1')
  const second = await original('2')
  await seed(first, second)
  const amounts = { noop: false, transactions: ['交易樣本'], effects_added: [
    { event: 'submission.missing', subject_key: taskId, amount: -17 },
    { event: 'daily_quest.complete', amount: 4 },
  ], effects_reversed: [] }
  await settle(first, 'committed', { result: amounts })
  const mixed = await readCheckinHistory(queue.db, scope)
  expect(buildCheckinResult(mixed.round, mixed)).toMatchObject({ deduction: 37, reward: 4, estimated: true })
  await settle(second, 'committed', { result: { ...amounts, effects_added: [{ event: 'submission.missing', subject_key: taskId }] } })
  const settled = await readCheckinHistory(queue.db, scope)
  expect(buildCheckinResult(settled.round, settled)).toMatchObject({ deduction: null, reward: 4, estimated: false })
})

it('只有本輪拒絕計入沒送成，舊面板紀錄移除後仍保留原列', async () => {
  const first = await original('1')
  const other = await original('2')
  await seed(first)
  await settle(first, 'rejected', { code: 'STALE_STATE' })
  await settle(other, 'rejected', { code: 'STALE_STATE' })
  const operation = { accountId: scope.accountId, classId: scope.classId, op_id: first }
  await saveNeedsAttention(queue.db, scope, operation, { reason: 'STALE_STATE' })
  const before = await readCheckinHistory(queue.db, scope)
  expect(buildCheckinResult(before.round, before).buckets).toMatchObject({ attention: 0, failed: 1 })
  await deleteNeedsAttention(queue.db, scope, first)
  const after = await readCheckinHistory(queue.db, scope)
  const model = buildCheckinResult(after.round, after)
  expect(model.buckets).toMatchObject({ attention: 0, failed: 1 })
  expect(model.rows.map(row => [row.opId, row.original.handled, row.result.label])).toEqual([[first, true, '沒送成']])
})

it('未註冊觀察者時，結案交易不會開啟本輪紀錄', async () => {
  registerSettlementObserver()
  const first = await original('1')
  await seed(first)
  const applyReceipt = vi.spyOn(applier, 'applyReceipt')
  try {
    await settle(first, 'committed')
    expect(Array.from(applyReceipt.mock.calls[0][0].objectStoreNames)).toEqual(
      ['classState', 'confirmedRows', 'localLogin', 'needsAttention', 'queuedOps', 'queuedTargets'])
    expect(await queue.list()).toEqual([])
  } finally {
    applyReceipt.mockRestore()
  }
})

it('遠端復原只寫待送，不建立本機原輪，拒絕按目標回到同輪', async () => {
  const { confirmRemoteCheckinResult } = await import('./result-actions.js')
  const { readRemoteCheckinResult } = await import('./result-storage.js')
  const roundId = '測試原筆1'
  const row = { opId: roundId, studentId: '1', mark: 'missing', undoCode: 'OK',
    original: { phase: 'committed', deduction: 20, receipt: { status: 'committed', changes: [
      { entity: 'submission', key: { task_id: taskId, student_id: '1' }, prev_rev: 1, rev: 2 },
    ] } } }
  const snapshot = { round: { roundId, taskId, rows: [row] } }
  const plan = planResultConfirmation(buildCheckinResult(snapshot.round, { remote: true }))
  const source = { db: queue.db, token: undefined, getSnapshot: () => snapshot }
  const selection = { roundId, taskId, plan, isCurrent: () => true }
  expect(await confirmRemoteCheckinResult(scope, source, selection, runtime)).toBe('updated')
  const [undo] = await queue.list()
  expect(undo).toMatchObject({ type: 'op.undo', payload: { target_op_id: roundId } })
  expect(await readCheckinHistory(queue.db, scope)).toBeNull()
  expect((await readRemoteCheckinResult(queue.db, scope, snapshot)).round.rows[0].undo)
    .toMatchObject({ phase: 'queued', opId: undo.op_id })
  await settle(undo.op_id, 'rejected', { code: 'UNDO_CONFLICT',
    current: { reason: 'basis_changed', value: { status: 'makeup' } } })
  expect((await readRemoteCheckinResult(queue.db, scope, snapshot)).round.rows[0].undo)
    .toMatchObject({ phase: 'conflict', opId: undo.op_id, blocked: { now: '補交' } })
  expect(await readCheckinHistory(queue.db, scope)).toBeNull()
})

it('遠端確認交易發現同一繳交列已有待送時整批回滾', async () => {
  const { confirmRemoteCheckinResult } = await import('./result-actions.js')
  const roundId = '測試原筆1'
  const rows = ['1', '2'].map((id, index) => ({
    opId: '測試原筆' + (index + 1), studentId: id, mark: 'missing', undoCode: 'OK',
    original: { phase: 'committed', receipt: { status: 'committed', changes: [
      { entity: 'submission', key: { task_id: taskId, student_id: id }, prev_rev: 1, rev: 2 },
    ] } },
  }))
  const snapshot = { round: { roundId, taskId, rows } }
  const plan = planResultConfirmation(buildCheckinResult(snapshot.round, { remote: true }))
  const source = { db: queue.db, token: undefined, getSnapshot: () => snapshot }
  const existing = await original('2')
  expect(await confirmRemoteCheckinResult(scope, source, { roundId, taskId, plan, isCurrent: () => true }, runtime))
    .toBe('stale')
  expect((await queue.list()).map(op => op.op_id)).toEqual([existing])
  expect(runtime.wake).not.toHaveBeenCalled()
})


it('舊工作階段排定的自動點收復原不寫入同帳新登入', async () => {
  const { db } = queue
  const oldLogin = { accountId: scope.accountId, workspaceId: '原工作階段' }
  await saveLocalLogin(db, oldLogin)
  const opId = await original('1')
  await seed(opId)
  expect(await confirm(await confirmation())).toBe('updated')
  await settle(opId, 'committed')

  const transaction = db.transaction.bind(db)
  let relogin
  const spy = vi.spyOn(db, 'transaction').mockImplementation((stores, mode, ...options) => {
    const tx = transaction(stores, mode, ...options)
    if (mode === 'readonly' && Array.isArray(stores) && stores.includes(HISTORY_STORE) && !relogin) {
      relogin = saveLocalLogin(db, { ...oldLogin, workspaceId: '新工作階段' })
    }
    return tx
  })
  try {
    expect(await queueAutomaticCheckinUndos(db, scope.accountId, runtime)).toBe(false)
    await relogin
    expect(await queue.list()).toEqual([])
    expect(runtime.wake).toHaveBeenCalledOnce()
  } finally {
    spy.mockRestore()
  }
  expect(await queueAutomaticCheckinUndos(db, scope.accountId, runtime)).toBe(true)
  expect(await queue.list()).toMatchObject([{ type: 'op.undo', payload: { target_op_id: opId } }])
})
