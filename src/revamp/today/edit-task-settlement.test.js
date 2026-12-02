import { expect, test } from 'vitest'
import { applyReadRowsInTransaction, applyReceiptInTransaction, listConfirmedRows, observeSubmitSequenceInTransaction,
  RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { createOperation } from '../ops/index.js'
import { scope, setupQueue } from '../ops/ledger-test-support.js'
import { login, now } from '../read/read-fixtures.test-helper.js'
import { markSending, writeReceipts } from '../sender/sender-storage.js'
import { withScopeLogin } from '../session/login-identity.js'
import { clearLocalClass, getClassState, getDraft, listNeedsAttention, listOperations, readLocalClassClear,
  runStorageTransaction, saveAccountSetting, saveClassState, saveDraft, saveLocalLogin } from '../storage/queue-storage.js'
import { editSnapshot, saveTaskEdit } from './edit-task.js'

const queue = setupQueue()
const accountLogin = { ...login, workspaceId: '測試工作階段' }
const taskId = '測試作業01'
const task = { entity: 'task', key: { task_id: taskId }, rev: 1,
  value: { title: '測試作業01', page_text: 'p.12', task_type: '作業', due_on: '2026-12-02', voided: false } }
const applier = { stores: RECEIPT_APPLY_STORES, applyReceipt: applyReceiptInTransaction,
  observeSubmitSequence: observeSubmitSequenceInTransaction }

async function setup() {
  await saveLocalLogin(queue.db, accountLogin)
  await queue.seed(task)
  return withScopeLogin({ ...scope }, accountLogin)
}

async function send(current) {
  const { operation } = await createOperation(queue.db, current, 'task.update', { task_id: taskId, title: '測試作業02' }, queue.options)
  expect(await markSending(queue.db, current, [operation.op_id], now, new AbortController().signal)).toBeTruthy()
  return operation
}

function settle(current, { op_id }, { class_seq = 2, rejected = false } = {}) {
  const code = rejected ? 'STALE_STATE' : 'OK'
  const receipt = { op_id, status: rejected ? 'rejected' : 'committed', code,
    class_seq: rejected ? null : class_seq, committed_at: rejected ? null : '2026-12-02T00:00:00Z',
    changes: [{ entity: task.entity, key: task.key, prev_rev: 1, rev: 2, last_op_id: op_id, value: { title: '測試作業02' } }],
    result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] }, warnings: [] }
  return writeReceipts(queue.db, current, { actions: [{ op_id, type: rejected ? 'needs_attention' : 'remove', code, receipt }],
    submitClassSeq: class_seq }, applier, now)
}

test.each(['離班', '切入另一班', '重選同班'])('清除後在%s收到 OP-11 舊回應，建不回快取或序號', async situation => {
  const old = await setup()
  const operation = await send(old)
  const other = withScopeLogin({ ...scope, classId: '測試另一班' }, accountLogin)
  await saveDraft(queue.db, other, '測試草稿', 1)
  await saveDraft(queue.db, old, '測試草稿', 2)
  await saveAccountSetting(queue.db, scope.accountId, 'teacherPin', { status: 'unset' })
  await saveClassState(queue.db, old, { classSummary: { name: '測試班01' } })
  const opened = await readLocalClassClear(queue.db, old)
  expect((await clearLocalClass(queue.db, old, opened)).kind).toBe('cleared')
  const state = await getClassState(queue.db, other)
  const { clearGeneration } = await getClassState(queue.db, old)
  const next = withScopeLogin({ ...scope, clearGeneration }, accountLogin)
  const published = { ...task, rev: 2, value: { ...task.value, title: '測試作業02' } }
  const readNew = () => runStorageTransaction(queue.db, RECEIPT_APPLY_STORES, 'readwrite',
    tx => applyReadRowsInTransaction(tx, next, [published]))
  if (situation === '重選同班') await readNew()
  const otherOp = situation === '切入另一班' ? await createOperation(queue.db, other, 'task.update',
    { task_id: taskId, title: '測試另一班作業' }, queue.options) : null
  expect((await settle(old, operation, { class_seq: 99 })).read).toBeUndefined()
  expect((await settle(old, operation, { rejected: true })).read).toBeUndefined()
  expect(await listConfirmedRows(queue.db, next)).toMatchObject(situation === '重選同班' ? [published] : [])
  expect(await listOperations(queue.db, next)).toEqual([])
  expect(await listNeedsAttention(queue.db, next)).toEqual([])
  expect(await getDraft(queue.db, next, '測試草稿')).toBeUndefined()
  expect(await getClassState(queue.db, next)).toMatchObject({ clearGeneration, seenSeq: 0, appliedSeq: 0 })
  expect(await getClassState(queue.db, other)).toEqual(state)
  expect(await getDraft(queue.db, other, '測試草稿')).toBe(1)
  if (otherOp) expect(await listOperations(queue.db, other)).toEqual([otherOp.operation])
  if (situation !== '重選同班') await readNew()
  const result = await createOperation(queue.db, next, 'task.update', { task_id: taskId, title: '測試作業03' }, queue.options)
  expect(result).toMatchObject({ kind: 'created', operation: { client_seq: 1, expect: { rev: 2 } } })
})

test('同帳重登攔舊收據，原 OP-11 在新會話以原編號結案', async () => {
  const old = await setup()
  const operation = await send(old)
  const nextLogin = { ...accountLogin, token: '測試新權杖', workspaceId: '測試新工作階段' }
  await saveLocalLogin(queue.db, nextLogin)
  await expect(settle(old, operation)).rejects.toMatchObject({ code: 'STALE_LOGIN' })
  expect(await listConfirmedRows(queue.db, old)).toMatchObject([task])
  expect(await listOperations(queue.db, old)).toMatchObject([{ op_id: operation.op_id }])
  const next = withScopeLogin({ ...scope }, nextLogin)
  await settle(next, operation)
  expect(await listOperations(queue.db, next)).toEqual([])
  expect(await listConfirmedRows(queue.db, next)).toMatchObject([{ rev: 2, last_op_id: operation.op_id,
    value: { title: '測試作業02' } }])
})

test('同一工作階段更新權杖仍可從已展示且剛成立的編輯接續', async () => {
  const old = await setup()
  const predecessors = await send(old)
  const projected = (await queue.project()).rows[0]
  const snapshot = editSnapshot(projected)
  expect(snapshot.expect).toEqual({ after_op: predecessors.op_id })
  await settle(old, predecessors)
  await saveLocalLogin(queue.db, { ...accountLogin, token: '測試刷新權杖' })
  expect(await saveTaskEdit({ db: queue.db, scope: old, taskId, snapshot,
    input: { ...projected.value, page_text: 'p.13' }, isCurrent: () => true })).toBe('created')
  expect(await listOperations(queue.db, old)).toMatchObject([{
    expect: { rev: 2 }, payload: { task_id: taskId, page_text: 'p.13' },
  }])
})
