import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { reapplyAttention } from '../attention/attention.js'
import { accountReceiptStores, applyReceiptInTransaction, listConfirmedRows, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { describeTargets } from '../ops/index.js'
import { logout } from '../session/session.js'
import {
  clearLocalClass, getAccountSetting, getClassState, getLocalLogin, listNeedsAttention,
  listOperations, openQueueDatabase, readLocalClassClear, removeOperationInTransaction, runStorageTransaction,
  saveAccountSetting, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { queueQuickTags, readQuickTags } from './comment-quick-tags-storage.js'

const first = { accountId: '測試老師01', classId: '測試一班' }
const other = { ...first, classId: '測試二班' }
const subject = '綜合活動'
const name = 'commentQuickTags'
const tags = ['測試新增']
const laterTags = ['測試第二次']
const active = () => true
const get = async (db, scope = first, field = subject) => (await readQuickTags(db, scope)).subjects[field]
const put = (db, scope, list, field = subject, basis) => queueQuickTags(db, scope, field, list, basis, active)
const seed = db => saveAccountSetting(db, first.accountId, name, [])
const clock = { now: Date.now }

async function withDatabase(run) {
  const factory = new IDBFactory()
  const db = await openQueueDatabase({ factory })
  try {
    await saveLocalLogin(db, { accountId: first.accountId, expiresAt: new Date(Date.now() + 60000).toISOString() })
    await saveAccountSetting(db, first.accountId, 'teacherPin', { status: 'unset' })
    for (const scope of [first, other]) await saveClassState(db, scope, {
      listedOnServer: true, classSummary: { name: scope.classId, status: 'active' }, classSummaryRev: 1,
    })
    await run(db, factory)
  } finally {
    db.close()
  }
}

async function settle(db, operation, change, seq = 1) {
  const receipt = change && { status: 'committed', class_seq: seq, changes: [change] }
  return runStorageTransaction(db, [...RECEIPT_APPLY_STORES, ...accountReceiptStores([{ receipt }]),
    'queuedOps', 'queuedTargets', 'needsAttention'], 'readwrite', async tx => {
    if (receipt) await applyReceiptInTransaction(tx, first, receipt)
    await removeOperationInTransaction(tx, first, operation.op_id, change ? undefined : {
      reason: 'STALE_STATE', current: { rev: 4, value: laterTags },
    })
  })
}

test('未知基線不入列，已知後同班串接、跨班顯示待送且同科禁止再編', () => withDatabase(async (db, factory) => {
  expect((await readQuickTags(db, first)).known).toBe(false)
  expect((await put(db, first, tags, subject, await get(db))).kind).not.toBe('created')
  await seed(db)
  const firstSave = await put(db, first, tags, subject, await get(db))
  expect(firstSave).toMatchObject({ kind: 'created', operation: { expect: { rev: 0 }, payload: { subject, tags } } })
  expect(await get(db, other)).toMatchObject({ tags, pending: true, blocked: true })
  expect((await put(db, other, laterTags, subject, await get(db, other))).kind).not.toBe('created')
  expect((await put(db, other, tags, '數學', await get(db, other, '數學'))).kind).toBe('created')
  const second = await put(db, first, laterTags, subject, await get(db))
  expect(second).toMatchObject({ kind: 'created', operation: { expect: { after_op: firstSave.operation.op_id } } })
  const reopened = await openQueueDatabase({ factory })
  try {
    expect(await get(reopened, other)).toMatchObject({ tags: laterTags, pending: true })
  } finally { reopened.close() }
  await settle(db, firstSave.operation)
  expect((await get(db)).tags).toBeNull()
  await settle(db, second.operation)
  const issues = await listNeedsAttention(db, first)
  expect(issues.map(issue => issue.op_id)).toContain(second.operation.op_id)
  expect(await reapplyAttention({ db, describeTargets, clock }, first, [second.operation.op_id]))
    .toEqual({ kind: 'unsupported' })
}))

test('收據與出列原子保存完整值及班級序號，晚到重播不覆蓋帳號新版', () => withDatabase(async db => {
  await seed(db)
  const { operation } = await put(db, first, tags, subject, await get(db))
  const change = { entity: 'comment_quick_tags', key: subject, prev_rev: 0, rev: 1,
    last_op_id: operation.op_id, prev_value: null, value: tags }
  await settle(db, operation, change)
  expect(await get(db, other)).toMatchObject({ tags, pending: false, expect: { rev: 1 } })
  expect(await listOperations(db, first)).toEqual([])
  expect(await listConfirmedRows(db, first)).toEqual([])
  expect(await getClassState(db, first)).toMatchObject({ appliedSeq: 1, seenSeq: 1 })
  const newer = { subject, tags: [], rev: 3, last_op_id: crypto.randomUUID() }
  await saveAccountSetting(db, first.accountId, name, [newer])
  await runStorageTransaction(db, [...RECEIPT_APPLY_STORES, 'accountSettings'], 'readwrite',
    tx => applyReceiptInTransaction(tx, first, { status: 'committed', class_seq: 1, changes: [change] }))
  expect(await getAccountSetting(db, first.accountId, name)).toEqual([newer])
}))

test('開框基線變更與班況重讀停寫，零差異零筆；單班清除保留，重建裝置資料庫未知', () => withDatabase(async db => {
  await seed(db)
  const basis = await get(db)
  expect((await put(db, first, null, subject, basis)).kind).toBe('unchanged')
  const newer = { subject, tags, rev: 1, last_op_id: crypto.randomUUID() }
  await saveAccountSetting(db, first.accountId, name, [newer])
  expect((await put(db, first, null, subject, basis)).kind).toBe('stale')
  await saveClassState(db, first, { classStatusReadRequired: true })
  expect((await put(db, first, null, subject, await get(db))).kind).not.toBe('created')
  expect(await listOperations(db, first)).toEqual([])
  const confirm = await readLocalClassClear(db, first)
  expect(await clearLocalClass(db, first, confirm)).toMatchObject({ kind: 'cleared' })
  expect(await getAccountSetting(db, first.accountId, name)).toEqual([newer])
  const clean = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    expect(await getAccountSetting(clean, first.accountId, name)).toBeUndefined()
    expect(await listOperations(clean, first)).toEqual([])
  } finally { clean.close() }
}))

test('標籤待送計入原班清除確認及共用登出保留規則', () => withDatabase(async db => {
  await seed(db)
  const before = await readLocalClassClear(db, first)
  expect(before.summary.total).toBe(0)
  const { operation } = await put(db, first, tags, subject, await get(db))
  const after = await readLocalClassClear(db, first)
  expect(after.summary).toMatchObject({ total: 1, queue: 1 })
  expect((await readLocalClassClear(db, other)).summary.total).toBe(0)
  expect(await clearLocalClass(db, first, before)).toMatchObject({ kind: 'changed', snapshot: after })
  expect(await logout({ db })).toBe(true)
  expect(await getLocalLogin(db)).toBeUndefined()
  expect(await getAccountSetting(db, first.accountId, name)).toEqual([])
  await saveLocalLogin(db, { accountId: first.accountId, expiresAt: new Date(Date.now() + 60000).toISOString() })
  expect(await listOperations(db, first)).toEqual([operation])
  expect(await get(db, other)).toMatchObject({ tags, pending: true, blocked: true })
}))
