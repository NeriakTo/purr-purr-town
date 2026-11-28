import { classDefaultId } from './class-default-id.js'

const shopProductPath = '/data/settings/shop/products/'
const productDefaults = [
  ['prod_homework_off', '減功課卡', '📝', 1, 10],
  ['prod_nap_free', '午休免睡卡', '😴', 2, 5],
  ['prod_nap_read', '午休閱讀卡', '📖', 3, 5],
  ['prod_nap_game', '午休桌遊卡', '🎲', 4, 3],
  ['prod_nap_camp', '午休露營卡', '⛺', 5, 1],
  ['prod_nap_tablet', '午休平板卡', '📱', 6, 1],
]

function optionalText(value) {
  return value == null || typeof value === 'string'
}

function validStock(value) {
  return value === null || (Number.isInteger(value) && value >= 0 && value <= 2147483647)
}

function mapProduct({ id, class_id, raw, source_path: path }, errors) {
  const { name, icon = null, description = null, price, priceUnit = 'point', stock = null, initialStock = null } = raw
  const fields = [
    ['name', name, typeof name === 'string'],
    ['icon', icon, optionalText(icon)],
    ['description', description, optionalText(description)],
    ['price', price, Number.isFinite(price) && price >= 0],
    ['priceUnit', priceUnit, ['point', 'fish', 'cookie'].includes(priceUnit)],
    ['stock', stock, validStock(stock)],
    ['initialStock', initialStock, validStock(initialStock)],
  ]
  for (const [field, value, valid] of fields) {
    if (!valid) errors.push({ code: 'INVALID_IMPORTED_PRODUCT', path: path + '/' + field, value: value ?? null })
  }
  return {
    class_id, product_id: id, name, icon, description, price, price_unit: priceUnit,
    stock, initial_stock: initialStock, disabled: false, rev: 1, last_op_id: null,
  }
}

function mapItem({ id, class_id, student_id, product_id, raw, source_path: path }, students, products, ignored, errors) {
  if (!students.has(student_id)) {
    errors.push({ code: 'INVALID_IMPORTED_INVENTORY_STUDENT', path, value: student_id })
  }
  if (!products.has(product_id)) {
    const code = ignored.has(product_id) ? 'IGNORED_INVENTORY_PRODUCT' : 'INVALID_IMPORTED_INVENTORY_PRODUCT'
    errors.push({ code, path: path + '/itemId', value: raw.itemId ?? null })
  }
  for (const field of ['name', 'icon']) {
    if (!optionalText(raw[field])) {
      errors.push({ code: 'INVALID_IMPORTED_INVENTORY_TEXT', path: path + '/' + field, value: raw[field] })
    }
  }
  return {
    class_id, item_id: id, student_id, product_id, product_name: raw.name ?? '', product_icon: raw.icon || '🎁',
    purchase_transaction_id: null, status: 'held', rev: 1, last_op_id: null,
  }
}

export function mapShop(rows, settings, errors) {
  const classId = rows.classes[0].id
  let products
  const ignored = new Set()
  if (settings.has('shop')) {
    products = []
    for (const row of rows.products) {
      if (row.source_path.startsWith(shopProductPath)) products.push(mapProduct(row, errors))
      else ignored.add(row.id)
    }
  } else if (settings.has('storeItems')) {
    // Legacy dashboard loading and settings restoration choose different product lists.
    errors.push({ code: 'LEGACY_STORE_ITEMS_NEEDS_RULING', path: '/data/settings/storeItems', value: null })
    return { products: [], inventory_items: [] }
  } else {
    products = productDefaults.map(([code, name, icon, price, stock]) => ({
      class_id: classId, product_id: classDefaultId(classId, 'product', code), name, icon,
      description: null, price, price_unit: 'cookie', stock, initial_stock: stock,
      disabled: false, rev: 1, last_op_id: null,
    }))
  }

  const studentIds = new Set(rows.students.map(row => row.id))
  const productIds = new Set(products.map(row => row.product_id))
  const inventory_items = rows.inventory_items.map(row => mapItem(row, studentIds, productIds, ignored, errors))
  return { products, inventory_items }
}
