import { afterEach, beforeEach, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { openQueueDatabase, listOperations, runStorageTransaction, saveLocalLogin } from '../storage/queue-storage.js'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { createPurchase, createUseItem, productPricePoints, projectors, shopOperationProgress } from './index.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const purchase = { student_id: '測試學生', product_id: '測試商品', expect_price_points: 100 }
const useItem = { item_id: '測試道具' }
const product = { entity: 'product', key: { product_id: purchase.product_id }, rev: 2,
  value: { price: 2, price_unit: 'fish', stock: 3, disabled: true } }
const account = { entity: 'account', key: { student_id: purchase.student_id }, rev: 3,
  value: { balance: 10, total_earned: 20 } }
const setting = { entity: 'setting', key: { key: 'currency' }, rev: 2,
  value: { value: { tier1: { rate: ' +50' } } } }
let db
let options

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId })
  await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, [product, account, setting]),
  )
  let next = 0
  options = {
    now: () => 0,
    randomUUID: () => '00000000-0000-4000-8000-' + String(++next).padStart(12, '0'),
    isConnectionReady: () => true,
  }
})
afterEach(() => db.close())

it.each([
  ['購買', createPurchase, purchase], ['使用道具', createUseItem, useItem],
])('%s 只有連線閘門成功才保存', async (_label, create, input) => {
  expect(await create(db, scope, input, { ...options, isConnectionReady: () => false })).toMatchObject({
    kind: 'connection_required',
  })
  expect(await create(db, scope, input, { ...options, isConnectionReady: undefined })).toMatchObject({
    kind: 'connection_required',
  })
  expect(await listOperations(db, scope)).toEqual([])
  expect(await create(db, scope, input, options)).toMatchObject({ kind: 'created' })
  expect(await listOperations(db, scope)).toHaveLength(1)
})

it('購買與使用道具只等待定案而不預估任何列', async () => {
  const before = await readProjectedRows(db, scope, projectors)
  const bought = await createPurchase(db, scope, purchase, options)
  expect(bought.operation.payload.item_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  const used = await createUseItem(db, scope, useItem, options)
  const after = await readProjectedRows(db, scope, projectors)
  expect(after.rows).toEqual(before.rows)
  expect(after.rows.some(row => row.entity === 'inventory_item')).toBe(false)
  expect(after.unprojectedOperations).toEqual([bought, used].map(({ operation: { op_id, status } }) => ({ op_id, status })))
})

it('顯示價格和本機已確認價格不同時拒絕購買', async () => {
  expect(await createPurchase(db, scope, { ...purchase, expect_price_points: 99 }, options))
    .toEqual({ kind: 'price_changed', pricePoints: 100 })
  expect(await listOperations(db, scope)).toEqual([])
})

it.each([
  ['point', 2, { tier1: { rate: 50 } }, 2],
  ['fish', 2, { tier1: { rate: 100 } }, 200],
  ['fish', 2, { tier1: { rate: ' +50' } }, 100],
  ['fish', 2, { tier1: { rate: 100.9 } }, 200],
  ['fish', 2, { tier1: { rate: 0 } }, 200],
  ['fish', 2, { tier1: { rate: -50 } }, 200],
  ['fish', 2, { tier1: { rate: '無' } }, 200],
  ['fish', 2, undefined, 200],
  ['cookie', 2, { tier1: { rate: 5 }, tier2: { rate: 50 } }, 100],
  ['cookie', 2, undefined, 2000],
  ['fish', 0.29, undefined, 29],
])('價格換算遵循單位、整數前綴與預設值 %#', (price_unit, price, currency, expected) => {
  expect(productPricePoints({ price_unit, price }, currency)).toBe(expected)
})

it.each([
  ['shop.purchase', 'held'], ['inventory.use', 'used'],
])('%s 的完成狀態以待送、需要處理、已確認物品判斷', (type, status) => {
  const operation = { type, op_id: '測試操作', payload: useItem }
  const itemRow = { entity: 'inventory_item', key: useItem, rev: 2, value: { status } }
  const progress = input => shopOperationProgress(operation, input)
  expect(progress({ queued: { ...operation, status: 'queued' }, itemRow })).toBe('processing')
  expect(progress({ queued: { ...operation, status: 'queued', attempts: 1 } })).toBe('confirming')
  expect(progress({ itemRow })).toBe('completed')
  expect(progress({ attention: { op_id: operation.op_id }, itemRow })).toBe('not_committed')
  expect(progress({})).toBe('unknown')
  expect(progress({ itemRow: { ...itemRow, key: { item_id: '另一件物品' } } })).toBe('unknown')
  if (type === 'inventory.use') {
    expect(progress({ itemRow: { ...itemRow, value: { status: 'held' } } })).toBe('unknown')
  }
})
