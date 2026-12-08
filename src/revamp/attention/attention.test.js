import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import rejected from '../../../docs/revamp/frontend-queue/samples/submit-rejected.json'
import { createOperation, describeTargets } from '../ops/index.js'
import {
  createOperations, listNeedsAttention, listOperations, openQueueDatabase, removeOperation,
  saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { acknowledgeAttention, acknowledgeAttentionReason, readAttentionGroups, reapplyAttention } from './attention.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const payload = { task_id: '測試作業', student_id: '測試學生甲', status: 'missing' }
const target = { entity: 'submission', key: { task_id: payload.task_id, student_id: payload.student_id } }
const current = { ...rejected.receipts[0].current, rev: 4, value: { status: 'makeup' } }
const fixed = ['CANCEL_CLASS_FORBIDDEN', 'CANCEL_REQUEST_REJECTED', 'CANCEL_ALREADY_SETTLED']

let db
let context

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId, token: '測試用假權杖' })
  context = { db, describeTargets, clock: { now: () => 4000 }, transport: { send: vi.fn() } }
})

afterEach(() => db.close())

async function add(input = {}, details = {}) {
  const [op] = await createOperations(db, scope, [{
    type: 'submission.set_status', payload, expect: { rev: 3 }, targets: [target], ...input,
  }])
  await removeOperation(db, scope, op.op_id, {
    reason: 'STALE_STATE', code: 'STALE_STATE', current, ...details,
  })
  return op
}

const create = async () => {
  const result = await createOperation(db, scope, 'submission.set_status', payload, {
    now: context.clock.now, randomUUID: () => globalThis.crypto.randomUUID(),
  })
  expect(result.kind).toBe('created')
  return result.operation
}

const list = () => listNeedsAttention(db, scope)
const queue = () => listOperations(db, scope)
const ids = records => records.map(item => item.op_id)

it('知道了只刪紀錄，在未建成的班也不重送', async () => {
  const op = await add()
  expect(await acknowledgeAttention(context, scope, [op.op_id])).toEqual({ kind: 'acknowledged', count: 1 })
  expect(await list()).toEqual([])
  expect(await queue()).toEqual([])
  expect(context.transport.send).not.toHaveBeenCalled()
  const second = await add()
  await saveClassState(db, scope, { notCreated: true })
  expect(await acknowledgeAttention(context, scope, [second.op_id])).toMatchObject({ kind: 'acknowledged' })
})

it('依原因全部知道了，拒絕略過兩種未完成放棄', async () => {
  await Promise.all([add(), add(), add()])
  const other = await add({}, { reason: 'NOT_FOUND' })
  const [forbidden, rejectedCancel, settled] = await Promise.all(fixed.map(reason => add({}, { reason })))
  expect(await acknowledgeAttentionReason(context, scope, 'STALE_STATE')).toEqual({ kind: 'acknowledged', count: 3 })
  for (const [op, reason] of [[forbidden, fixed[0]], [rejectedCancel, fixed[1]]]) {
    expect(await acknowledgeAttention(context, scope, [op.op_id])).toEqual({ kind: 'requires_cancellation', reason })
    expect(await acknowledgeAttentionReason(context, scope, reason)).toEqual({ kind: 'requires_cancellation', reason })
  }
  expect(await acknowledgeAttentionReason(context, scope, fixed[2])).toEqual({ kind: 'acknowledged', count: 1 })
  expect(ids(await list())).toEqual(expect.arrayContaining(ids([other, forbidden, rejectedCancel])))
  expect(await list()).toHaveLength(3)
  expect(ids(await list())).not.toContain(settled.op_id)
})

it('仍要改採老師看見的第 4 版，並同時換成新編號與排序號', async () => {
  const original = await add()
  const { kind, operation } = await reapplyAttention(context, scope, [original.op_id])
  expect(kind).toBe('reapplied')
  expect(operation).toMatchObject({ payload, expect: { rev: 4 }, status: 'queued' })
  expect(operation.op_id).not.toBe(original.op_id)
  expect(operation.client_seq).toBeGreaterThan(original.client_seq)
  expect(await list()).toEqual([])
  expect(await queue()).toEqual([operation])
})

it('建立新操作失敗時保留原紀錄', async () => {
  const original = await add()
  const before = await list()
  const broken = { ...context, describeTargets: () => ({ expectTarget: target, targets: [{ entity: 'submission', key: null }] }) }
  expect(await reapplyAttention(broken, scope, [original.op_id])).toEqual({ kind: 'storage_error' })
  expect(await list()).toEqual(before)
  expect(await queue()).toEqual([])
})

it('真的目標描述讓後續操作接到重建的那一筆', async () => {
  const original = await create()
  await removeOperation(db, scope, original.op_id, { code: 'STALE_STATE', current })
  const { operation } = await reapplyAttention(context, scope, [original.op_id])
  expect(operation.expect).toEqual({ rev: 4 })
  expect((await create()).expect).toEqual({ after_op: operation.op_id })
})

it('同一列尚有待送時仍要改接續該操作', async () => {
  const original = await add()
  const head = await create()
  const { operation } = await reapplyAttention(context, scope, [original.op_id])
  expect(operation.expect).toEqual({ after_op: head.op_id })
})

it.each([
  ['提議衝突', {}, { current: { ...current, proposal: null } }],
  ['多列衝突', {}, { current: { ...current, items: [] } }],
  ['負版本', {}, { current: { ...current, rev: -1 } }],
  ['原本無版本條件', { expect: undefined }, {}],
  ['其他錯誤', {}, { code: 'NOT_FOUND' }],
  ['無版本目標', { type: '測試操作' }, {}],
  ['點收提議', { type: 'submission.propose' }, {}],
  ['座位表存檔', {
    type: 'seating.save',
    payload: { rows: 2, cols: 2, view: 'teacher', seats: {}, objects: {}, custom_objects: [] },
    targets: [{ entity: 'seating', key: { class_id: scope.classId } }],
  }, { current: { entity: 'seating', key: { class_id: scope.classId }, rev: 4,
    value: { rows: 2, cols: 2, view: 'teacher', seats: { '0_1': '測試學生甲' }, objects: {}, custom_objects: [] } } }],
])('仍要改不支援%s', async (_label, input, details) => {
  const op = await add(input, details)
  const before = await list()
  expect(await reapplyAttention(context, scope, [op.op_id])).toEqual({ kind: 'unsupported' })
  expect(await list()).toEqual(before)
  expect(await queue()).toEqual([])
})

it('未建成的班不能仍要改，舊紀錄保留', async () => {
  const op = await add()
  await saveClassState(db, scope, { notCreated: true })
  expect(await reapplyAttention(context, scope, [op.op_id])).toEqual({ kind: 'class_not_created' })
  expect(ids(await list())).toEqual([op.op_id])
  expect(await queue()).toEqual([])
})

it('晚回的目標描述可合併前後操作，仍要改只採最後一筆', async () => {
  const first = await add()
  const latest = await add({ payload: { ...payload, status: 'late' }, expect: { after_op: first.op_id } })
  context.describeTargets = async op => {
    await new Promise(resolve => setImmediate(resolve))
    const description = describeTargets(op)
    return { ...description, subject: undefined }
  }
  const [group, ...others] = await readAttentionGroups(context, scope)
  expect(others).toEqual([])
  expect(group).toMatchObject({ count: 2, latest: { op_id: latest.op_id }, actions: ['acknowledge', 'reapply'] })
  expect(ids(group.members)).toEqual(ids([first, latest]))
  const result = await reapplyAttention(context, scope, ids(group.members))
  expect(result).toMatchObject({ kind: 'reapplied', operation: { payload: latest.payload, expect: { rev: 4 } } })
  expect(await list()).toEqual([])
  expect(await queue()).toEqual([result.operation])
})

it('同列點收提議依目標合併，固定原因各自保留', async () => {
  const proposal = { type: 'submission.propose', expect: undefined }
  const same = await Promise.all(['NOT_FOUND', 'STALE_STATE', 'NOT_FOUND'].map(code => add(proposal, { code })))
  const other = await add({ ...proposal, payload: { ...payload, student_id: '測試學生乙' } })
  await Promise.all(fixed.map(reason => add({}, { reason })))
  const groups = await readAttentionGroups(context, scope)
  expect(groups.map(group => [group.count, group.actions])).toEqual([
    [3, ['acknowledge']], [1, ['acknowledge']], [1, ['retry_cancellation']], [1, ['retry_cancellation']], [1, ['acknowledge']],
  ])
  expect(ids(groups[0].members)).toEqual(ids(same))
  expect(groups[1].latest.op_id).toBe(other.op_id)
  expect(await acknowledgeAttention(context, scope, ids(groups[0].members))).toEqual({ kind: 'acknowledged', count: 3 })
  expect(await list()).toHaveLength(4)
})

it.each([
  ['描述同步拋錯', () => { throw new Error('測試目標描述失敗') }],
  ['描述非同步拒絕', () => Promise.reject(new Error('測試目標描述失敗'))],
  ['目標列鍵含 undefined', op => ({
    ...describeTargets(op), subject: { ...target, key: { ...target.key, student_id: undefined } },
  })],
])('%s 時獨立分組，仍可單筆知道了', async (_label, describeBroken) => {
  const normal = await add()
  const [normalGroup] = await readAttentionGroups(context, scope)
  expect(normalGroup.actions).toEqual(['acknowledge', 'reapply'])

  const broken = await add({ expect: { after_op: normal.op_id } })
  context.describeTargets = op => op.op_id === broken.op_id ? describeBroken(op) : describeTargets(op)
  const groups = await readAttentionGroups(context, scope)
  expect(groups).toEqual([normalGroup, {
    members: [expect.objectContaining({ op_id: broken.op_id })],
    latest: expect.objectContaining({ op_id: broken.op_id }),
    count: 1,
    actions: ['acknowledge'],
    describeFailed: true,
  }])
  expect(await acknowledgeAttention(context, scope, ids(groups[1].members)))
    .toEqual({ kind: 'acknowledged', count: 1 })
  expect(await readAttentionGroups(context, scope)).toEqual([normalGroup])
})

it('本機換帳號後無法處置舊帳號資料', async () => {
  const op = await add()
  await saveLocalLogin(db, { accountId: '另一個測試帳號', token: '另一個假權杖' })
  expect(await acknowledgeAttention(context, scope, [op.op_id])).toEqual({ kind: 'account_mismatch' })
  expect(await reapplyAttention(context, scope, [op.op_id])).toEqual({ kind: 'account_mismatch' })
  expect(ids(await list())).toEqual([op.op_id])
})
