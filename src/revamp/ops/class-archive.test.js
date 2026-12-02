import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createOperation } from './index.js'
import { withLocalClassCreation } from '../data/predicted-data.js'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { DEFAULT_MARK } from '../checkin/checkin-model.js'
import { discardDraft, discardEmptyDraftWithHistory } from '../checkin/checkin-storage.js'
import { HISTORY_STORE, saveCheckinHistory } from '../checkin-result/result-storage.js'
import { completeFullRead } from '../read/read-storage.js'
import { writeReceipts } from '../sender/sender-storage.js'
import { fixture, scope, signIn } from '../sender/settlement-fixtures.test-helper.js'
import { logout } from '../session/session.js'
import { clearLocalClass, getClassState, getDraft, getLocalLogin, listNeedsAttention, listOperations, readClassWritePolicy, readLocalClassClear,
  runStorageTransaction, saveAccountSetting, saveClassState, saveDraft, updateOperation } from '../storage/queue-storage.js'

let f
beforeEach(async () => {
  f = await fixture()
  await saveAccountSetting(f.db, scope.accountId, 'teacherPin', { status: 'unset' })
})
afterEach(async () => { await f.close() })
const options = { now: Date.now, randomUUID: () => crypto.randomUUID() }
const command = (db, target, status, revision) =>
  createOperation(db, target, 'class.set_status', { class_id: target.classId, status, class_rev: revision }, options)
const summary = (rev, status) => saveClassState(f.db, scope, {
  classSummaryRev: rev, listedOnServer: true, classSummary: { name: '測試班01', status },
})
const confirmed = (rev, status) => runStorageTransaction(f.db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, [{ entity: 'class', key: { class_id: scope.classId }, rev, value: { status } }]))

it('冷選班使用摘要版次且同帳雙頁只能入列一筆', async () => {
  await summary(8, 'active')
  const target = { ...scope, login: await getLocalLogin(f.db), clearGeneration: 0 }
  const results = await Promise.all([command(f.db, target, 'archived', 8), command(f.peer, target, 'archived', 8)])
  expect(results.filter(result => result.kind === 'created')).toHaveLength(1)
  const queue = await listOperations(f.db, scope)
  expect(queue).toHaveLength(1)
  expect(queue[0]).toMatchObject({ client_seq: 1, expect: { rev: 8 }, payload: { status: 'archived' } })
})

it('版本推進或同版矛盾時拒用原點擊的版本', async () => {
  await summary(8, 'active')
  await confirmed(8, 'archived')
  expect((await command(f.db, scope, 'archived', 8)).kind).not.toBe('created')
  await confirmed(9, 'active')
  expect((await command(f.db, scope, 'archived', 8)).kind).not.toBe('created')
  expect(await listOperations(f.db, scope)).toEqual([])
})

it('未知版本與同一 class 目標有待送寫入時零封存操作', async () => {
  expect((await command(f.db, scope, 'archived', 8)).kind).not.toBe('created')
  await summary(8, 'active')
  await createOperation(f.db, scope, 'class.set_status', { class_id: scope.classId, status: 'archived' }, options)
  expect((await command(f.peer, scope, 'archived', 8)).kind).not.toBe('created')
  expect(await listOperations(f.db, scope)).toHaveLength(1)
})

it.each([
  ['archived', null],
  ['active', 'archived'],
  ['archived', 'active'],
])('已確認 %s、在途 %s 擋舊頁新增班務和草稿', async (state, next) => {
  await summary(8, state)
  if (next) expect((await command(f.db, scope, next, 8)).kind).toBe('created')
  const original = await listOperations(f.db, scope)
  const input = { task_id: '測試任務', student_id: '測試01', status: 'on_time' }
  expect((await createOperation(f.peer, scope, 'submission.set_status', input, options)).kind).not.toBe('created')
  await expect(saveDraft(f.peer, scope, '測試稿', {})).rejects.toHaveProperty('code')
  expect(await listOperations(f.db, scope)).toEqual(original)
})

it('取消封存待送時，較新的現用班級證據仍須等原件結案才能恢復寫入', async () => {
  await summary(8, 'archived')
  const target = { ...scope, login: await getLocalLogin(f.db), clearGeneration: 0 }
  const { operation } = await command(f.db, target, 'active', 8)
  expect(operation.expect).toEqual({ rev: 8 })
  await summary(9, 'active')
  expect(await readClassWritePolicy(f.db, target)).toMatchObject({ status: 'active', rev: 9, code: 'CLASS_STATUS_REFRESH' })
  const input = { task_id: '測試任務', student_id: '測試01', status: 'on_time' }
  expect(await createOperation(f.peer, target, 'submission.set_status', input, options)).toMatchObject({
    kind: 'storage_error', code: 'CLASS_STATUS_REFRESH',
  })
  await expect(saveDraft(f.peer, target, '測試稿', {})).rejects.toMatchObject({ code: 'CLASS_STATUS_REFRESH' })
  expect(await listOperations(f.db, target)).toEqual([operation])
  await writeReceipts(f.db, target, { submitClassSeq: 9, actions: [{
    type: 'remove', op_id: operation.op_id, receipt: {
      op_id: operation.op_id, status: 'rejected', code: 'STALE_STATE', receipt_id: '測試收據', class_seq: null,
      current: { entity: 'class', key: { class_id: scope.classId }, rev: 9, value: { status: 'active' } },
    },
  }] }, f.context.receiptApplier, Date.now)
  expect(await listOperations(f.db, target)).toEqual([])
  expect(await readClassWritePolicy(f.db, target)).toMatchObject({ status: 'active', rev: 9, code: undefined })
  expect(await createOperation(f.peer, target, 'submission.set_status', input, options)).toMatchObject({
    kind: 'created', operation: { client_seq: 2 },
  })
})

it.each(['archived', 'notCreated'])('%s 只允許明確捨棄同登入與班級代次的草稿', async state => {
  const task = '測試作業'
  const id = JSON.stringify(['teacher-checkin', task])
  const draft = { generation: 'first' }
  await saveDraft(f.db, scope, id, draft)
  if (state === 'archived') await summary(8, 'archived')
  else await saveClassState(f.db, scope, { notCreated: true })
  const target = { ...scope, login: await getLocalLogin(f.db), clearGeneration: 0 }
  await expect(discardDraft(f.peer, target, task, 'older')).rejects.toMatchObject({ code: 'CHECKIN_DRAFT_CHANGED' })
  await saveClassState(f.db, scope, { clearGeneration: 1 })
  await expect(discardDraft(f.peer, target, task, 'first')).rejects.toMatchObject({ code: 'STALE_CLASS' })
  expect(await getDraft(f.db, scope, id)).toEqual(draft)
  await discardDraft(f.peer, { ...target, clearGeneration: 1 }, task, 'first')
  expect(await getDraft(f.db, scope, id)).toBeUndefined()
  expect(await listOperations(f.db, scope)).toEqual([])
})

it.each(['archived', 'notCreated'])('%s 離開點收時保留已有上一輪的空草稿，清除仍計入草稿', async status => {
  const taskId = '測試作業'
  const draftId = JSON.stringify(['teacher-checkin', taskId])
  const draft = { generation: 'first', marks: new Map(), excludedGroups: new Set(), changes: new Map(), choice: DEFAULT_MARK }
  await summary(8, 'active')
  await saveDraft(f.db, scope, draftId, draft)
  await runStorageTransaction(f.db, [HISTORY_STORE], 'readwrite', tx =>
    saveCheckinHistory(tx, scope, { taskId, date: '2026-12-03', title: taskId, people: [{ id: '測試01', name: '測試01', seat: 1 }] }, [{
      op_id: '測試輪次', createdAt: 123, payload: { student_id: '測試01', status: 'on_time' },
    }]))
  if (status === 'archived') await summary(9, 'archived')
  else await saveClassState(f.db, scope, { notCreated: true })
  const target = { ...scope, login: await getLocalLogin(f.db), clearGeneration: 0 }
  expect(await discardEmptyDraftWithHistory(f.peer, target, taskId, draft.generation)).toBe(false)
  expect(await getDraft(f.db, scope, draftId)).toEqual(draft)
  const snapshot = await readLocalClassClear(f.db, target)
  expect(snapshot.summary.total).toBe(1)
  expect(await clearLocalClass(f.peer, target, snapshot)).toEqual({ kind: 'cleared' })
  expect(await getDraft(f.db, { ...target, clearGeneration: 1 }, draftId)).toBeUndefined()
})

it.each([['active', 'archived'], ['archived', 'active']])('班級 %s 切到 %s 的晚到收據不可重建已清除班級', async (prior, next) => {
  await summary(8, prior)
  const target = { ...scope, login: await getLocalLogin(f.db), clearGeneration: 0 }
  const { operation } = await command(f.db, target, next, 8)
  await updateOperation(f.db, target, operation.op_id, { status: 'sending' })
  const decision = { submitClassSeq: 9, actions: [{ type: 'remove', op_id: operation.op_id, receipt: {
    op_id: operation.op_id, status: 'committed', code: 'OK', class_seq: 9,
    result: { transactions: [], effects_added: [], effects_reversed: [] },
    changes: [{ entity: 'class', key: { class_id: scope.classId }, prev_rev: 8, rev: 9, value: { status: next } }],
  } }] }
  const snapshot = await readLocalClassClear(f.db, target)
  expect(await clearLocalClass(f.peer, target, snapshot)).toEqual({ kind: 'cleared' })
  const current = { ...target, clearGeneration: 1 }
  const cleared = await getClassState(f.db, current)
  await writeReceipts(f.db, target, decision, f.context.receiptApplier, Date.now)
  expect(await getClassState(f.db, current)).toEqual(cleared)
  expect(await listOperations(f.db, current)).toEqual([])
  const policy = await readClassWritePolicy(f.db, current)
  expect(policy.rev).toBeUndefined()
  expect(policy.pending).toBeUndefined()
})

const createOpId = 'test-create'
const snapshot = { payload: { name: '測試班01', student_ids: ['測試01'] } }
it('建班已受阻但尚未標記未建成仍補原名冊投影', () => {
  expect(withLocalClassCreation([], { createOpId, classCreation: { ...snapshot, outcome: 'blocked' } }))
    .toEqual([{ op_id: createOpId, type: 'class.create', status: 'local', payload: snapshot.payload }])
})

it.each([
  { classCreation: { ...snapshot, listed: true }, createOpId, notCreated: true },
  { classCreation: { ...snapshot, outcome: 'committed' }, createOpId },
  { notCreated: true, createOpId },
  { classCreation: snapshot, notCreated: true },
])('排除無效建班快照與已列班級的舊名冊 %#', state => {
  const queue = [{ op_id: 'test-task', type: 'task.publish' }]
  expect(withLocalClassCreation(queue, state)).toBe(queue)
})

it('待送的原建班操作保持原順序及內容', () => {
  const queue = [{ op_id: createOpId, type: 'class.create' }, { op_id: 'test-task', type: 'task.publish' }]
  expect(withLocalClassCreation(queue, { createOpId, classCreation: snapshot, notCreated: true })).toBe(queue)
})

async function reject(operation, code, current, submitClassSeq = 8) {
  await updateOperation(f.db, scope, operation.op_id, { status: 'sending' })
  const receipt = { op_id: operation.op_id, status: 'rejected', code, class_seq: null, current }
  const result = await writeReceipts(f.db, scope, { submitClassSeq, actions: [
    { type: 'needs_attention', op_id: operation.op_id, code, current, receipt },
  ] }, f.context.receiptApplier, Date.now)
  return { receipt, result }
}

it('封存版本衝突保留原件，新證據更新班級且老師另外按才有新編號', async () => {
  await summary(8, 'active')
  const { operation } = await command(f.db, scope, 'archived', 8)
  const { receipt, result } = await reject(operation, 'STALE_STATE', { rev: 9, value: { status: 'archived' } })
  expect(result.read).toMatchObject({ classStatus: true })
  expect(await listOperations(f.db, scope)).toEqual([])
  expect(await listNeedsAttention(f.db, scope)).toMatchObject([{ op_id: operation.op_id,
    operation: { expect: { rev: 8 }, payload: { status: 'archived' } }, receipt }])
  expect(await readClassWritePolicy(f.db, scope)).toMatchObject({ status: 'archived', rev: 9, code: 'CLASS_ARCHIVED' })
  const { operation: next } = await command(f.db, scope, 'active', 9)
  expect(next).toMatchObject({ expect: { rev: 9 }, payload: { status: 'active' } })
  expect(next.op_id).not.toBe(operation.op_id)
})

it('一般班務封存拒收撤待送，舊讀取不能解除停用，新讀取可恢復且原件不復活', async () => {
  await summary(8, 'active')
  const [op] = await f.create()
  const { receipt, result } = await reject(op, 'CLASS_ARCHIVED', undefined, 9)
  expect(result.read).toMatchObject({ classStatus: true })
  expect(await listOperations(f.db, scope)).toEqual([])
  expect(await listNeedsAttention(f.db, scope)).toMatchObject([{ op_id: op.op_id, receipt }])
  expect(await readClassWritePolicy(f.db, scope)).toMatchObject({ code: 'CLASS_STATUS_REFRESH' })
  const active = [{ entity: 'class', key: { class_id: scope.classId }, rev: 10, value: { status: 'active' } }]
  await applyRows(f.db, active)
  await completeFullRead(f.db, scope, 9, active)
  await completeFullRead(f.db, scope, 8, active, { id: op.op_id })
  expect(await readClassWritePolicy(f.db, scope)).toMatchObject({ code: 'CLASS_STATUS_REFRESH' })
  await completeFullRead(f.db, scope, 10, active, { id: op.op_id })
  expect(await readClassWritePolicy(f.db, scope)).toMatchObject({ rev: 10, status: 'active', code: undefined })
  expect(await listOperations(f.db, scope)).toEqual([])
  expect(await listNeedsAttention(f.db, scope)).toMatchObject([{ op_id: op.op_id, receipt }])
})

it('較新的已確認現用班狀態不因舊封存拒收回退', async () => {
  await summary(8, 'active')
  const [op] = await f.create()
  await confirmed(10, 'active')
  await saveClassState(f.db, scope, { readSyncedSeq: 10, seenSeq: 10 })
  await reject(op, 'CLASS_ARCHIVED', undefined, 9)
  expect(await readClassWritePolicy(f.db, scope)).toMatchObject({ rev: 10, status: 'active', code: undefined })
})

it('同一版本的相反收據先停寫，重讀成功才恢復', async () => {
  await summary(8, 'active')
  const { operation } = await command(f.db, scope, 'archived', 8)
  await confirmed(9, 'active')
  await reject(operation, 'STALE_STATE', { rev: 9, value: { status: 'archived' } }, 9)
  expect(await readClassWritePolicy(f.db, scope)).toMatchObject({ code: 'CLASS_STATUS_REFRESH' })
  const rows = [{ entity: 'class', key: { class_id: scope.classId }, rev: 9, value: { status: 'active' } }]
  await completeFullRead(f.db, scope, 9, rows, { id: operation.op_id })
  expect(await readClassWritePolicy(f.db, scope)).toMatchObject({ status: 'active', code: undefined })
})

it.each([
  ['active', 'archived', scope.accountId, 'STALE_LOGIN'],
  ['archived', 'active', '測試另一帳號', 'ACCOUNT_MISMATCH'],
])('原帳登出後 %s 切到 %s 的晚到回覆不能寫入新登入', async (prior, next, nextAccount, code) => {
  await summary(8, prior)
  const originalLogin = await getLocalLogin(f.db)
  const target = { ...scope, login: originalLogin, clearGeneration: 0 }
  const { operation } = await command(f.db, target, next, 8)
  await updateOperation(f.db, target, operation.op_id, { status: 'sending' })
  const original = await listOperations(f.db, scope)
  const before = await getClassState(f.db, scope)
  expect(await logout({ db: f.peer }, { expected: originalLogin })).toBe(true)
  await signIn(f.peer, 'ef'.repeat(32), nextAccount, { expectedLogin: null })
  const current = await getLocalLogin(f.db)
  const decision = { submitClassSeq: 9, actions: [{ type: 'needs_attention', op_id: operation.op_id,
    code: 'STALE_STATE', receipt: { op_id: operation.op_id, status: 'rejected', code: 'STALE_STATE', current: { rev: 9, value: { status: next } } },
  }] }
  await expect(writeReceipts(f.db, target, decision, f.context.receiptApplier, Date.now)).rejects.toMatchObject({ code })
  expect(await getLocalLogin(f.db)).toEqual(current)
  expect(await getClassState(f.db, scope)).toEqual(before)
  expect(await listOperations(f.db, scope)).toEqual(original)
  expect(await listNeedsAttention(f.db, scope)).toEqual([])
})

function applyRows(db, rows) {
  return runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, rows))
}
