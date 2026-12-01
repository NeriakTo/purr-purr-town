import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { projectors } from '../ops/index.js'
import { listOperations, openQueueDatabase, runStorageTransaction, saveClassState, saveLocalLogin } from '../storage/queue-storage.js'
import { readShop, submitPurchase } from './shop-data.js'

const controls = vi.hoisted(() => ({ state: {}, runtime: null, notify: vi.fn() }))
vi.mock('../app/app-store.js', () => ({
  appStore: { getState: () => controls.state, notifyDataChanged: controls.notify },
}))
vi.mock('../app/sync-runtime-browser.js', () => ({ getSyncRuntime: () => controls.runtime }))
const scope = { accountId: '測試帳號', classId: '測試班級' }
const product = { entity: 'product', key: { product_id: '測試商品' }, rev: 1,
  value: { name: '測試商品', price: 20, price_unit: 'point', stock: 3, disabled: false } }
const student = { entity: 'student', key: { student_id: '測試01' }, rev: 1,
  value: { name: '測試01', enrollment_status: 'enrolled' } }
const account = { entity: 'account', key: student.key, rev: 1, value: { balance: 100, total_earned: 175 } }
const draft = { studentId: '測試01', productId: '測試商品', points: 20 }
let db
let ready
let fresh

const apply = (rows, classScope = scope) => runStorageTransaction(db, RECEIPT_APPLY_STORES,
  'readwrite', tx => applyReadRowsInTransaction(tx, classScope, rows))
const buy = () => submitPurchase(db, scope, draft)
beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { onLine: true })
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId })
  await apply([product, student, account])
  controls.state = { db, scope, status: 'ready', login: { accountId: scope.accountId } }
  let listener
  let sequence = 0
  ready = vi.fn(() => true)
  fresh = vi.fn(() => {
    queueMicrotask(() => listener({ ...scope, status: 'idle', result: { kind: 'success' } }))
    return true
  })
  controls.runtime = {
    getState: () => ({ status: 'running' }), isConnectionReady: ready,
    requestRead: fresh, subscribeReadState: fn => { listener = fn; return () => {} },
    operationOptions: {
      now: () => 0, isConnectionReady: ready,
      randomUUID: () => '00000000-0000-4000-8000-' + String(++sequence).padStart(12, '0'),
    },
    wake: vi.fn(),
  }
})
afterEach(() => { db.close(); vi.unstubAllGlobals() })

it('讀取限同帳號班級，以確認商品及餘額為準，並可識別空目錄', async () => {
  const other = { ...scope, classId: '測試別班' }
  await apply([{ ...product, value: { ...product.value, price: 500 } }], other)
  const data = await readShop(db, scope)
  expect(data.confirmed).toEqual(expect.arrayContaining([expect.objectContaining({ ...product })]))
  expect(data.queue).toEqual([])
  expect((await readShop(db, { ...scope, classId: '測試空班' })).confirmed).toEqual([])
  expect(await readShop(db, { ...scope, accountId: '測試換帳號' })).toBeNull()
})

it('同價同鍵建立真 OP-31，醒來與通知各一次，沒有購買預估', async () => {
  await apply([{ ...product, rev: 2, value: { ...product.value, stock: 2 } }])
  const { kind, operations: [op] } = await buy()
  expect(kind).toBe('created')
  expect(op).toMatchObject({ type: 'shop.purchase', ...scope, payload: {
    student_id: draft.studentId, product_id: draft.productId, item_id: expect.any(String), expect_price_points: 20,
  } })
  expect(Object.keys(op.payload).sort()).toEqual(['expect_price_points', 'item_id', 'product_id', 'student_id'])
  expect(op.op_id).not.toBe(op.payload.item_id)
  expect(controls.notify).toHaveBeenCalledTimes(1)
  expect(controls.runtime.wake).toHaveBeenCalledTimes(1)
  expect((await readProjectedRows(db, scope, projectors)).rows.map(row => row.value))
    .toEqual((await readShop(db, scope)).confirmed.map(row => row.value))
  expect((await buy()).kind).toBe('created')
  const pending = await listOperations(db, scope)
  expect(pending).toHaveLength(2)
  expect(pending[1].op_id).not.toBe(op.op_id)
})

it('連線需要當班的可送出執行環境、讀取成功及交易連線檢查', async () => {
  const runtime = controls.runtime
  controls.runtime = { ...runtime, getState: () => ({ status: 'signed_out' }) }
  expect(await buy()).toMatchObject({ kind: 'connection_required' })
  expect(fresh).not.toHaveBeenCalled()
  controls.runtime = runtime
  fresh.mockReturnValueOnce(false)
  expect(await buy()).toMatchObject({ kind: 'connection_required' })
  ready.mockReturnValueOnce(false)
  expect(await buy()).toMatchObject({ kind: 'connection_required' })
  ready.mockImplementationOnce(() => { throw new Error('測試連線') })
  expect(await buy()).toMatchObject({ kind: 'connection_check_failed' })
  expect(await listOperations(db, scope)).toEqual([])
  expect(runtime.wake).not.toHaveBeenCalled()
})

it('未建成、餘額缺列、商品與村民停用都停在入列前', async () => {
  await saveClassState(db, scope, { notCreated: true })
  expect(await buy()).toMatchObject({ kind: 'not_created' })
  await saveClassState(db, scope, { notCreated: false })
  await apply([{ ...account, rev: 2, value: {} }])
  expect(await buy()).toMatchObject({ kind: 'price_unavailable' })
  await apply([{ ...account, rev: 3 }, { ...student, rev: 2, value: { ...student.value, enrollment_status: 'archived' } }])
  expect(await buy()).toMatchObject({ kind: 'changed' })
  await apply([{ ...student, rev: 3 }, { ...product, rev: 2, value: { ...product.value, disabled: true } }])
  expect(await buy()).toMatchObject({ kind: 'changed' })
  expect(await listOperations(db, scope)).toEqual([])
})

it('最新確認價及入列交易內價變更各自阻擋舊草稿', async () => {
  await apply([{ ...product, rev: 2, value: { ...product.value, price: 22 } }])
  expect(await buy()).toMatchObject({ kind: 'price_changed' })
  await apply([{ ...product, rev: 3 }])
  const uuid = controls.runtime.operationOptions.randomUUID
  let raced = false
  controls.runtime.operationOptions.randomUUID = () => {
    if (!raced) {
      raced = true
      void apply([{ ...product, rev: 4, value: { ...product.value, price: 25 } }])
    }
    return uuid()
  }
  expect(await buy()).toMatchObject({ kind: 'price_changed' })
  expect(await listOperations(db, scope)).toEqual([])
})

it('跨分頁短鎖以帳號、班級及買家為鍵，鎖忙、換班與存入失敗皆零入列', async () => {
  const request = vi.fn(async (_key, _options, callback) => callback(null))
  vi.stubGlobal('navigator', { onLine: true, locks: { request } })
  expect(await buy()).toMatchObject({ kind: 'busy' })
  expect(request).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify([scope.accountId, scope.classId, draft.studentId]).slice(1, -1)),
    { ifAvailable: true }, expect.any(Function))
  request.mockImplementationOnce(async (_key, _options, callback) => {
    controls.state.scope = { ...scope, classId: '測試別班' }
    return callback({})
  })
  expect(await buy()).toMatchObject({ kind: 'changed' })
  controls.state.scope = scope
  request.mockImplementationOnce(async (_key, _options, callback) => callback({}))
  controls.runtime.operationOptions.randomUUID = () => { throw new Error('測試持久化失敗') }
  expect((await buy()).kind).not.toBe('created')
  expect(await listOperations(db, scope)).toEqual([])
  expect(controls.notify).not.toHaveBeenCalled()
})
