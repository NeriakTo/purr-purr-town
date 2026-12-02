import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createOperation } from './index.js'
import { withLocalClassCreation } from '../data/predicted-data.js'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { discardDraft } from '../checkin/checkin-storage.js'
import { fixture, scope } from '../sender/settlement-fixtures.test-helper.js'
import { getDraft, getLocalLogin, listOperations, runStorageTransaction, saveClassState, saveDraft } from '../storage/queue-storage.js'

let f
beforeEach(async () => { f = await fixture() })
afterEach(async () => { await f.close() })
const options = { now: Date.now, randomUUID: () => crypto.randomUUID() }
const command = (db, target, status, revision) =>
  createOperation(db, target, 'class.set_status', { class_id: target.classId, status, class_rev: revision }, options)
const summary = (rev, status) => saveClassState(f.db, scope, {
  classSummaryRev: rev, listedOnServer: true, classSummary: { status },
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
