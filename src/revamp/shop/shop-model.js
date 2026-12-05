import { productPricePoints } from '../ops/index.js'
import { sumAmounts } from '../ops/ledger-state.js'
import { digits } from '../passport/passbook-model.js'
import { settingsSnapshot } from '../settings/settings-data.js'

export const SHOP_NAME = '橘喵商店'

const eligible = new Set(['enrolled', 'home_study'])
const versionReady = row => !row.incomplete && Number.isSafeInteger(row.rev) && row.rev > 0
const named = value => typeof value === 'string' && value.trim() !== ''

export function buildShop(confirmed) {
  const { byAddress } = settingsSnapshot(confirmed)
  const currency = byAddress.get('currency')
  const meta = byAddress.get('shopMeta')
  const tiers = { point: currency.value.base, fish: currency.value.tier1, cookie: currency.value.tier2 }
  const balances = new Map(confirmed.filter(row => row.entity === 'account' && versionReady(row))
    .map(row => [row.key.student_id, row.value?.balance]))

  const students = confirmed.filter(row => row.entity === 'student' && versionReady(row) &&
    eligible.has(row.value?.enrollment_status) && named(row.value?.name))
    .map(({ key: { student_id: id }, value }) => ({
      id, name: value.name, avatar: value.avatar, seat: value.seat_number,
      balance: Number.isFinite(balances.get(id)) ? balances.get(id) : undefined,
    }))
    .sort((a, b) => (a.seat ?? Infinity) - (b.seat ?? Infinity) || a.id.localeCompare(b.id))

  const products = confirmed.filter(row => row.entity === 'product' && named(row.value?.name) && row.value.disabled !== true)
    .map(row => {
      const { name, icon, description, price, price_unit: denomination } = row.value
      const inventoryKnown = versionReady(row) && row.value.disabled === false
      const stock = inventoryKnown ? row.value.stock : undefined
      const pricingKnown = inventoryKnown && (denomination === 'point' || !currency.incomplete)
      const points = pricingKnown ? productPricePoints(row.value, currency.value) : undefined
      const ready = (stock === null || (Number.isInteger(stock) && stock >= 0)) && points !== undefined
      return {
        id: row.key.product_id, name, icon, description, stock: stock === null ? 0 : stock,
        points, price: points === undefined ? undefined : price, denomination, ready,
        unit: tiers[denomination]?.name,
      }
    })

  return { students, products, baseName: tiers.point.name, meta: meta.incomplete ? {} : meta.value }
}

export function purchaseBlock(student, product) {
  if (product.stock === 0) return 'sold_out'
  if (!student) return 'unselected'
  if (!product.ready || !Number.isFinite(student.balance)) return 'price_unavailable'
  return student.balance < product.points ? 'insufficient' : null
}

export function purchaseShortfall(student, product) {
  return sumAmounts([product.points, -student.balance])
}

// 單位跟著老師在貨幣設定取的最小單位名稱，和選人區的餘額寫法一致。
export function shortfallText(student, product, baseName) {
  return '還差 ' + digits(purchaseShortfall(student, product)) + ' ' + baseName
}

export function shopAvailability(data, offline, connected) {
  if (data?.state.notCreated) return '這個班沒有建成，不能再記'
  if (offline) return '離線中，現在不能買'
  if (!connected) return '連線確認後才能購買'
  return null
}

export function purchaseOutcome(data, operation, event, initial) {
  if (!operation) return 'confirm'
  const { op_id, payload } = operation
  const outcome = event?.op_id === op_id ? event.outcome : undefined
  const item = data?.confirmed?.find(row => row.entity === 'inventory_item' && row.key.item_id === payload.item_id)
  if (outcome === 'committed') return 'committed'
  if (item && versionReady(item) && item.last_op_id === op_id &&
      item.value?.student_id === payload.student_id && item.value.product_id === payload.product_id) return 'committed'
  const stored = data?.readOperation
  if (stored?.op_id === op_id && stored.type === 'shop.purchase' &&
      stored.payload.student_id === payload.student_id && stored.payload.product_id === payload.product_id &&
      stored.payload.item_id === payload.item_id) return 'committed'
  if (['rejected', 'programmer_error', 'cancelled'].includes(outcome) ||
      data?.attention?.some(row => row.op_id === op_id)) return 'rejected'
  const pending = data?.queue?.find(row => row.op_id === op_id)
  return initial && (!pending || ['queued', 'sending'].includes(pending.status)) &&
    !pending?.lastCode && (pending?.attempts ?? 0) < 2 ? 'processing' : 'confirming'
}

export function confirmedPurchaseBalance(data, operation) {
  if (!operation) return null
  const { op_id, payload } = operation
  const account = data?.confirmed.find(row => row.entity === 'account' && row.key.student_id === payload.student_id)
  if (!account || !versionReady(account) || account.last_op_id !== op_id) return null
  const after = account.value?.balance
  const price = payload.expect_price_points
  // 兩個安全整數才能從這筆確認餘額精確還原扣除前的值。
  return [after, price, after + price].every(Number.isSafeInteger) ? { before: after + price, after } : null
}

export function rejectionMessage(code, current, originalPoints) {
  switch (code) {
    case 'OUT_OF_STOCK': return '沒有買成：這個商品剛好賣完了'
    case 'INSUFFICIENT_BALANCE': return '沒有買成：點數不足'
    case 'ENTITY_INACTIVE': return '沒有買成：商品或村民已停用'
    case 'PRICE_CHANGED':
      return current?.ready && current.points !== originalPoints
        ? '沒有買成：價格剛改成' + current.price + current.unit
        : '沒有買成：商品價格已變更'
    default: return '沒有買成'
  }
}
