import { expect, it } from 'vitest'
import { buildShop, purchaseBlock, purchaseOutcome, purchaseShortfall, rejectionMessage, shortfallText } from './shop-model.js'

const row = (entity, field, id, value, extra) => ({ entity, key: { [field]: id }, value, rev: 1, ...extra })
const student = (id, enrollment_status, extra) => row('student', 'student_id', id,
  { name: '測試' + id, seat_number: Number(id), enrollment_status }, extra)
const product = (id, value, extra) => row('product', 'product_id', id,
  { name: '測試' + id, price: 2, price_unit: 'point', stock: 4, disabled: false, ...value }, extra)
const account = (id, balance, extra) => row('account', 'student_id', id, { balance }, extra)
const setting = (id, value, extra) => row('setting', 'key', id, { value }, extra)
const attempt = { op_id: '測試操作', payload: { student_id: '01', product_id: '02', item_id: '03' } }

it('確認名單照有效資格與穩定鍵排序，零餘額可見且缺餘額不補零', () => {
  const model = buildShop([
    student('04', 'archived'), student('02', 'home_study'), student('03', 'transferred'),
    student('01', 'enrolled'), student('05', 'enrolled', { incomplete: true }), student('06', 'enrolled'),
    account('01', 0), account('02', 125), account('06', 500, { incomplete: true }), account('99', 200),
  ])
  expect(model.students.map(({ id, name, balance }) => [id, name, balance])).toEqual([
    ['01', '測試01', 0], ['02', '測試02', 125], ['06', '測試06', undefined],
  ])
})

it('只列在售商品，舊空庫存等於售完，缺欄及缺版本分開處置', () => {
  const name = '測試商品'.repeat(30)
  const model = buildShop([
    product('01', { disabled: true }), product('02', { stock: 0 }), product('03', { stock: null, name }),
    product('04', { stock: undefined }), product('05', {}, { incomplete: true }), product('06', {}, { rev: undefined }),
    product('07', { name: null }), product('08', { stock: null }, { incomplete: true }),
  ])
  expect(model.products.map(({ id, stock, ready }) => [id, stock, ready])).toEqual([
    ['02', 0, true], ['03', 0, true], ['04', undefined, false], ['05', undefined, false], ['06', undefined, false],
    ['08', undefined, false],
  ])
  expect(model.products[1].name).toBe(name)
  expect(buildShop([product('01', { disabled: true })]).products).toEqual([])
})

it('三種貨幣沿確認設定換算，零價可買並讀商店圖示與名稱', () => {
  const model = buildShop([
    setting('currency', { base: { name: '測試點' }, tier1: { name: '測試魚', rate: 80 }, tier2: { name: '測試餅', rate: 500 } }),
    setting('shopMeta', { name: '測試商店', icon: '🎒' }),
    product('01', { price: 0 }), product('02', { price_unit: 'fish' }), product('03', { price_unit: 'cookie' }),
  ])
  expect(model).toMatchObject({ baseName: '測試點', meta: { name: '測試商店', icon: '🎒' } })
  expect(model.products.map(({ points, unit }) => [points, unit])).toEqual([[0, '測試點'], [160, '測試魚'], [1000, '測試餅']])
  expect(purchaseBlock({ balance: 0 }, model.products[0])).toBeNull()
  const [uncertain] = buildShop([setting('currency', {}, { incomplete: true }), product('03', { price_unit: 'fish' })]).products
  expect(uncertain).toMatchObject({ price: undefined, points: undefined })
  expect(purchaseBlock({ balance: 10000 }, uncertain)).toBe('price_unavailable')
})

it('售完優先於餘額不足，資料缺漏與未選不會開放購買', () => {
  const good = { ready: true, points: 9, stock: 4 }
  expect(purchaseBlock({ balance: 0 }, { ...good, stock: 0 })).toBe('sold_out')
  expect(purchaseBlock({ balance: 0 }, { ...good, stock: 0, ready: false })).toBe('sold_out')
  expect(purchaseBlock({ balance: 0 }, good)).toBe('insufficient')
  expect(purchaseBlock({ balance: undefined }, good)).toBe('price_unavailable')
  expect(purchaseBlock(undefined, good)).toBe('unselected')
})

it.each([
  ['積分與正餘額', 'point', 1200, 75, 1125],
  ['小魚乾與零餘額', 'fish', 2, 0, 160],
  ['貓餅乾與負餘額', 'cookie', 3, -25, 1525],
  ['舊資料含小數金額', 'point', 0.3, 0.1, 0.2],
])('餘額不足時用自訂匯率計算差額：%s', (_label, price_unit, price, balance, expected) => {
  const { students: [buyer], products: [item] } = buildShop([
    setting('currency', { tier1: { rate: 80 }, tier2: { rate: 500 } }),
    student('01', 'enrolled'), account('01', balance), product('01', { price, price_unit }),
  ])
  expect(purchaseShortfall(buyer, item)).toBe(expected)
})

it('差額單位跟著老師自訂的最小單位名稱', () => {
  const { students: [buyer], products: [item], baseName } = buildShop([
    setting('currency', { base: { name: '測試點' }, tier1: { rate: 80 }, tier2: { rate: 500 } }),
    student('01', 'enrolled'), account('01', 75), product('01', { price: 1200, price_unit: 'point' }),
  ])
  expect(shortfallText(buyer, item, baseName)).toBe('還差 1,125 測試點')
})

it('正常首次在途等候，回應遺失、接手與逾時改確認中', () => {
  const queue = [{ ...attempt, status: 'sending', attempts: 1 }]
  expect(purchaseOutcome({ queue }, attempt, undefined, true)).toBe('processing')
  expect(purchaseOutcome({ queue }, attempt, undefined, false)).toBe('confirming')
  expect(purchaseOutcome({ queue: [{ ...queue[0], lastCode: 'RESPONSE_LOST' }] }, attempt, undefined, true)).toBe('confirming')
  expect(purchaseOutcome({ queue: [] }, attempt, undefined, false)).toBe('confirming')
})

it('結清只認同一筆、同一買家與道具鍵，拒絕沿原異常', () => {
  const item = row('inventory_item', 'item_id', '03', { student_id: '02', product_id: '02' }, { last_op_id: attempt.op_id })
  const data = { confirmed: [item], queue: [], attention: [] }
  expect(purchaseOutcome(data, attempt, { op_id: '測試他筆', outcome: 'committed' }, false)).toBe('confirming')
  const usable = { ...item, value: { ...item.value, student_id: '01' } }
  expect(purchaseOutcome({ ...data, confirmed: [usable] }, attempt, undefined, false)).toBe('committed')
  expect(purchaseOutcome({ ...data, confirmed: [{ ...usable, last_op_id: '測試他筆' }] }, attempt, undefined, false)).toBe('confirming')
  expect(purchaseOutcome(data, attempt, { op_id: attempt.op_id, outcome: 'committed' }, false)).toBe('committed')
  expect(purchaseOutcome({ ...data, attention: [{ op_id: attempt.op_id }] }, attempt, undefined, false)).toBe('rejected')
  const original = { ...attempt, type: 'shop.purchase' }
  expect(purchaseOutcome({ ...data, readOperation: original }, attempt, undefined, false)).toBe('committed')
  const otherProduct = { ...original, payload: { ...attempt.payload, product_id: '測試他商品' } }
  expect(purchaseOutcome({ ...data, readOperation: otherProduct }, attempt, undefined, false)).toBe('confirming')
})

it('拒收四種白話與未知新價僅由確實變更的權威商品補上', () => {
  const current = { ready: true, points: 12, price: 12, unit: '積分' }
  expect(rejectionMessage('OUT_OF_STOCK')).toBe('沒有買成：這個商品剛好賣完了')
  expect(rejectionMessage('INSUFFICIENT_BALANCE')).toBe('沒有買成：點數不足')
  expect(rejectionMessage('ENTITY_INACTIVE')).toBe('沒有買成：商品或村民已停用')
  expect(rejectionMessage('PRICE_CHANGED', { ...current, points: 9 }, 9)).toBe('沒有買成：商品價格已變更')
  expect(rejectionMessage('PRICE_CHANGED', { ...current, ready: false }, 9)).toBe('沒有買成：商品價格已變更')
  expect(rejectionMessage('PRICE_CHANGED', current, 9)).toBe('沒有買成：價格剛改成12積分')
})
