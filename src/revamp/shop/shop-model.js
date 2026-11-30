import { productPricePoints } from '../ops/index.js'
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
      const stock = row.value.stock === null ? 0 : row.value.stock
      const points = productPricePoints(row.value, currency.value)
      const ready = versionReady(row) && (denomination === 'point' || !currency.incomplete) &&
        Number.isInteger(stock) && stock >= 0 && points !== undefined && row.value.disabled === false
      return {
        id: row.key.product_id, name, icon, description, stock, points, price, denomination, ready,
        unit: tiers[denomination]?.name,
      }
    })

  return { students, products, baseName: tiers.point.name, meta: meta.incomplete ? {} : meta.value }
}

export function purchaseBlock(student, product) {
  if (product.ready && product.stock === 0) return 'sold_out'
  if (!student) return 'unselected'
  if (!product.ready || !Number.isFinite(student.balance)) return 'price_unavailable'
  return student.balance < product.points ? 'insufficient' : null
}

export function shopAvailability(data, offline, connected) {
  if (data?.state.notCreated) return '這個班沒有建成，不能再記'
  if (offline) return '離線中，現在不能買'
  if (!connected) return '連線確認後才能購買'
  return null
}
