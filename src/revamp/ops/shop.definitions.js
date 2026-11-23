import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { noTargets } from './registry.js'
import { InvalidOperationInput, newEntityId, requireId } from './validation.js'

const MAX_PRICE_POINTS = BigInt(Number.MAX_SAFE_INTEGER)

function decimalParts(value) {
  const [mantissa, exponent = '0'] = String(value).split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  return { digits: BigInt(whole + fraction), scale: Number(exponent) - fraction.length }
}

function integerRate(value) {
  // JSONB 以十進位輸出數字，字串則保留原本的寫法。
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const { digits, scale } = decimalParts(value)
    return scale < 0 ? digits / 10n ** BigInt(-scale) : digits * 10n ** BigInt(scale)
  }
  if (typeof value === 'string') {
    const prefix = /^[ \t\n\r\f\v]*\+?([0-9]+)/.exec(value)
    if (prefix) return BigInt(prefix[1])
  }
  return 0n
}

export function productPricePoints({ price, price_unit }, currency) {
  if (!Number.isFinite(price) || price < 0) return undefined
  if (price_unit === 'point') return price <= Number.MAX_SAFE_INTEGER ? price : undefined
  let rate
  if (price_unit === 'fish') rate = integerRate(currency?.tier1?.rate) || 100n
  else if (price_unit === 'cookie') rate = integerRate(currency?.tier2?.rate) || 1000n
  else return undefined

  // 先做十進位乘法，再轉回讀取介面使用的數字型別。
  const { digits, scale } = decimalParts(price)
  const product = digits * rate
  // 用整數比較原始乘積，避免超界小數轉成 Number 後捨入到上限。
  const exceedsLimit = scale < 0
    ? product > MAX_PRICE_POINTS * 10n ** BigInt(-scale)
    : product * 10n ** BigInt(scale) > MAX_PRICE_POINTS
  return exceedsLimit ? undefined : Number(product + 'e' + scale)
}

function preparePurchase({ student_id, product_id, expect_price_points }, { randomUUID }) {
  requireId(student_id, 'student_id')
  requireId(product_id, 'product_id')
  if (!Number.isFinite(expect_price_points) || expect_price_points < 0) {
    throw new InvalidOperationInput('expect_price_points', '顯示的積分價格須為非負數')
  }
  const item_id = newEntityId(randomUUID, 'item_id')
  return { payload: { student_id, product_id, item_id, expect_price_points } }
}

function describePurchase({ payload }) {
  // 購買輸入在產生道具鍵後才是可送出的操作。
  if (typeof payload?.item_id !== 'string' || typeof payload.product_id !== 'string') return noTargets()
  return { targets: [{ entity: 'product', key: { product_id: payload.product_id } }] }
}

async function checkPurchasePrice(tx, scope, { product_id, expect_price_points }) {
  const [products, settings] = await Promise.all([
    listConfirmedRowsByEntityInTransaction(tx, scope, 'product'),
    listConfirmedRowsByEntityInTransaction(tx, scope, 'setting'),
  ])
  const product = products.find(row => row.key.product_id === product_id)?.value
  const currency = settings.find(row => row.key.key === 'currency')?.value?.value
  const pricePoints = product && productPricePoints(product, currency)
  if (pricePoints == null) return { kind: 'price_unavailable' }
  if (pricePoints !== expect_price_points) return { kind: 'price_changed', pricePoints }
}

function prepareUseItem({ item_id }) {
  requireId(item_id, 'item_id')
  return { payload: { item_id } }
}

export function shopOperationProgress(operation, { queued, attention, itemRow } = {}) {
  const { type, op_id, payload } = operation
  if (type !== 'shop.purchase' && type !== 'inventory.use') return 'unknown'
  if (attention?.op_id === op_id) return 'not_committed'
  if (queued?.op_id === op_id) {
    return queued.attempts > 0 || queued.status === 'sending' || queued.lastCode ? 'confirming' : 'processing'
  }
  if (itemRow?.entity !== 'inventory_item' || itemRow.key.item_id !== payload.item_id || !itemRow.value) {
    return 'unknown'
  }
  if (type === 'shop.purchase') return 'completed'
  if (itemRow.value.status !== 'used') return 'unknown'
  if (itemRow.last_op_id && itemRow.last_op_id !== op_id) return 'unknown'
  return 'completed'
}

const waitForReceipt = {
  project: () => null,
  describeTargets: noTargets,
  requiresConnection: true,
}

export const definitions = [{
  ...waitForReceipt,
  type: 'shop.purchase',
  prepare: preparePurchase,
  describeTargets: describePurchase,
  checkInTransaction: checkPurchasePrice,
}, {
  ...waitForReceipt,
  type: 'inventory.use',
  prepare: prepareUseItem,
}]
