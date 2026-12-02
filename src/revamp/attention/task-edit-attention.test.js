import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { describeTargets } from '../ops/index.js'
import { withScopeLogin } from '../session/login-identity.js'
import {
  createOperations, listNeedsAttention, listOperations, openQueueDatabase, removeOperation,
  runStorageTransaction, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { acknowledgeAttention, readAttentionGroups, reapplyAttention } from './attention.js'

const login = { accountId: '測試帳號', token: '測試權杖', workspaceId: '測試會話' }
const scope = withScopeLogin({ accountId: login.accountId, classId: '測試班' }, login)
const taskId = '測試作業'
const target = { entity: 'task', key: { task_id: taskId } }
const current = { rev: 4, last_op_id: '測試異動', value: { title: '測試02', page_text: null, voided: false } }
let db
let context

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, login)
  context = { db, describeTargets, clock: { now: () => 4000 } }
})

afterEach(() => db.close())

async function enqueue(fields, expect = { rev: 3 }) {
  const [operation] = await createOperations(db, scope, [{
    type: 'task.update', payload: { task_id: taskId, ...fields }, expect, targets: [target],
  }])
  return operation
}

const reject = op => removeOperation(db, scope, op.op_id, { code: 'STALE_STATE', current })
const read = () => readAttentionGroups(context, scope)
const queue = () => listOperations(db, scope)
const pending = () => listNeedsAttention(db, scope)
const ids = members => members.map(record => record.op_id)
const write = (rev, value) => runStorageTransaction(db, ['localLogin', 'classState', 'confirmedRows'], 'readwrite',
  tx => applyReadRowsInTransaction(tx, scope, [{ ...target, rev, value }]))

it('相依編輯重排只送最後一筆尚未相等欄位，雙重決定只有一筆', async () => {
  const first = await enqueue({ title: '測試02' })
  const last = await enqueue({ title: '測試02', page_text: 'p.12' }, { after_op: first.op_id })
  await reject(first)
  await reject(last)
  const [{ members }] = await read()
  expect(ids(members)).toEqual([first.op_id, last.op_id])
  const outcomes = await Promise.all([1, 2].map(() => reapplyAttention(context, scope, ids(members), members)))
  expect(outcomes.filter(result => result.kind === 'reapplied')).toHaveLength(1)
  expect(await pending()).toEqual([])
  const operations = await queue()
  expect(operations).toHaveLength(1)
  expect(operations[0]).toMatchObject({ expect: { rev: 4 }, type: 'task.update' })
  expect(operations[0].payload).toEqual({ task_id: taskId, page_text: 'p.12' })
  expect(ids(members)).not.toContain(operations[0].op_id)
})

it('全部相等時零入列直接結清', async () => {
  await reject(await enqueue({ title: '測試02', page_text: null }))
  const [{ members }] = await read()
  expect(await reapplyAttention(context, scope, ids(members), members)).toMatchObject({ kind: 'acknowledged' })
  expect(await pending()).toEqual([])
  expect(await queue()).toEqual([])
})

it('重排寫入回滾時原拒收仍在，重試一次入列並結清', async () => {
  await reject(await enqueue({ title: '測試03' }))
  const [{ members }] = await read()
  const put = IDBObjectStore.prototype.put
  const failCounter = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (...args) {
    if (this.name === 'queueCounters') throw new Error('測試寫入中止')
    return put.apply(this, args)
  })
  try {
    expect(await reapplyAttention(context, scope, ids(members), members)).toMatchObject({ kind: 'storage_error' })
    expect(await pending()).toEqual(members)
    expect(await queue()).toEqual([])
  } finally {
    failCounter.mockRestore()
  }
  expect(await reapplyAttention(context, scope, ids(members), members)).toMatchObject({ kind: 'reapplied' })
  expect(await pending()).toEqual([])
  expect(await queue()).toMatchObject([{ client_seq: 2, payload: { task_id: taskId, title: '測試03' } }])
})

it.each(['更高版本', '未展示的待送', '已知作廢'])('重排阻擋%s並保留拒收紀錄', async condition => {
  await reject(await enqueue({ title: '測試03' }))
  const [{ members }] = await read()
  if (condition === '更高版本') await write(5, { ...current.value })
  if (condition === '未展示的待送') await enqueue({ title: '測試04' }, { rev: 4 })
  if (condition === '已知作廢') await write(4, { ...current.value, voided: true })
  const before = await queue()
  expect(await reapplyAttention(context, scope, ids(members), members)).toMatchObject({ kind: 'attention_changed' })
  expect(await queue()).toEqual(before)
  expect(await pending()).toEqual(members)
})

it.each(['清除代次', '同帳重登'])('失去%s後無法結清或重排舊編輯', async condition => {
  await reject(await enqueue({ title: '測試03' }))
  const [{ members }] = await read()
  if (condition === '清除代次') await saveClassState(db, scope, { clearGeneration: 1 })
  else await saveLocalLogin(db, { ...login, workspaceId: '測試新會話' })
  const reapply = await reapplyAttention(context, scope, ids(members), members)
  const acknowledge = await acknowledgeAttention(context, scope, ids(members), members)
  expect(reapply.kind).not.toBe('reapplied')
  expect(acknowledge.kind).not.toBe('acknowledged')
  expect(await queue()).toEqual([])
  expect(await pending()).toEqual(members)
})
