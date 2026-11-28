import { expect, it } from 'vitest'
import { planImport } from './import/plan.js'
import { convertForImport, importOptions, importSource } from './test-support/import-fixtures.js'
import { fixtureProduct, shopMarkers, shopSource } from './test-support/import-shop-fixtures.js'

function planSource(source) {
  const converted = convertForImport(source)
  return { converted, plan: planImport(converted, importOptions) }
}

it.each([false, true])('採用 shop.products 與缺欄預設（另有 storeItems：%s）', both => {
  const source = importSource()
  source.data.settings.shop = { products: [fixtureProduct()] }
  if (both) source.data.settings.storeItems = [fixtureProduct({ id: 'Ignored' })]
  const { converted, plan } = planSource(source)
  expect(converted.errors).toEqual([])
  expect(plan.errors).toEqual([])
  expect(plan.products).toEqual([{
    class_id: plan.class_id, product_id: converted.rows.products[0].id,
    name: shopMarkers.name, icon: '☆', description: shopMarkers.description, price: 1.5,
    price_unit: 'point', stock: null, initial_stock: null, disabled: false, rev: 1, last_op_id: null,
  }])
})

it.each([[[]], [[fixtureProduct()]]])('僅有 storeItems 時回報待裁定的來源分支 %#', storeItems => {
  const source = importSource()
  source.data.settings.storeItems = storeItems
  const { converted, plan } = planSource(source)
  expect(converted.errors).toEqual([])
  expect(plan.errors).toEqual([{ code: 'LEGACY_STORE_ITEMS_NEEDS_RULING', path: '/data/settings/storeItems', value: null }])
})

it('兩組皆缺席才補六項建班商品', () => {
  const { plan } = planSource(importSource())
  expect(plan.errors).toEqual([])
  expect(plan.products).toHaveLength(6)
  expect(plan.products.every(row => row.price_unit === 'cookie' && row.stock === row.initial_stock)).toBe(true)
})

it('明示空商品清單保留零列', () => {
  const source = importSource()
  source.data.settings = { shop: { products: [] }, storeItems: [fixtureProduct()] }
  const { plan } = planSource(source)
  expect(plan.errors).toEqual([])
  expect(plan.products).toEqual([])
})

it('背包指向被略過清單的商品時回報待裁定', () => {
  const source = shopSource()
  source.data.settings.storeItems = source.data.settings.shop.products
  source.data.settings.shop.products = [fixtureProduct({ id: 'selected' })]
  const { converted, plan } = planSource(source)
  expect(converted.errors).toEqual([])
  expect(plan.errors.map(({ code, path }) => [code, path])).toEqual([
    ['IGNORED_INVENTORY_PRODUCT', '/data/students/0/inventory/0/itemId'],
    ['IGNORED_INVENTORY_PRODUCT', '/data/students/0/inventory/1/itemId'],
  ])
})

it('同一學生的同商品多件各用自己的轉換編號、品名與圖示', () => {
  const { converted, plan } = planSource(shopSource())
  expect(plan.errors).toEqual([])
  expect(plan.inventory_items).toEqual(converted.rows.inventory_items.map((row, index) => ({
    class_id: row.class_id, item_id: row.id, student_id: row.student_id, product_id: row.product_id,
    product_name: index === 0 ? shopMarkers.snapshot : '', product_icon: index === 0 ? '◇' : '🎁',
    purchase_transaction_id: null, status: 'held', rev: 1, last_op_id: null,
  })))
  expect(new Set(plan.inventory_items.map(row => row.item_id)).size).toBe(2)
})

it.each([
  ['price', -1], ['price', Infinity], ['price', NaN], ['price', '3'],
  ['stock', -1], ['stock', 1.5], ['stock', 2147483648], ['initialStock', -1],
])('拒絕不合法商品欄位 %s %s', (field, value) => {
  const source = importSource()
  source.data.settings.shop = { products: [fixtureProduct({ [field]: value })] }
  const { converted, plan } = planSource(source)
  expect(converted.errors).toEqual([])
  expect(plan.errors).toEqual([{ code: 'INVALID_IMPORTED_PRODUCT', path: '/data/settings/shop/products/0/' + field, value }])
})

it('未知價格單位沿用轉換器拒絕', () => {
  const source = importSource()
  source.data.settings.shop = { products: [fixtureProduct({ priceUnit: 'other' })] }
  const { converted, plan } = planSource(source)
  expect(converted.errors).toContainEqual({ code: 'UNKNOWN_PRICE_UNIT', path: '/data/settings/shop/products/0/priceUnit', value: 'other' })
  expect(plan.errors.map(error => error.code)).toEqual(['NOT_READY_FOR_IMPORT'])
})

it('低層匯入對照拒絕已轉換背包列指向不存在的同班學生', () => {
  const converted = convertForImport(shopSource())
  converted.rows.inventory_items[0].student_id = 'missing-student'
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([{
    code: 'INVALID_IMPORTED_INVENTORY_STUDENT', path: '/data/students/0/inventory/0', value: 'missing-student',
  }])
})
