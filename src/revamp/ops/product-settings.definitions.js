import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

export const PRODUCT_UNITS = ['point', 'fish', 'cookie']

const targetOf = ({ product_id }) => ({ entity: 'product', key: { product_id } })

function describeTargets({ payload }) {
  const target = targetOf(payload)
  return { expectTarget: target, targets: [target], subject: target }
}

function prepareSave({ product_id, name, icon, price, price_unit, stock, initial_stock, description }, { randomUUID }) {
  if (product_id === undefined) product_id = newEntityId(randomUUID, 'product_id')
  requireId(product_id, 'product_id')
  requireText(name, 'name', 1, 100)
  if (!name.trim()) throw new InvalidOperationInput('name', '請輸入名稱')
  for (const [field, value] of Object.entries({ price, stock, initial_stock })) {
    if (!Number.isInteger(value) || value < 0 || value > 100000) {
      throw new InvalidOperationInput(field, '價格、庫存與初始庫存須為 0 到 100000 的整數')
    }
  }
  if (!PRODUCT_UNITS.includes(price_unit)) throw new InvalidOperationInput('price_unit', '無效的幣別')
  const payload = { product_id, name, price, price_unit, stock, initial_stock }
  for (const [field, value] of Object.entries({ icon, description })) {
    if (value == null) continue
    requireText(value, field, 0, Infinity)
    payload[field] = value
  }
  return { payload, expect: 'auto' }
}

function prepareRetire({ product_id }) {
  requireId(product_id, 'product_id')
  return { payload: { product_id }, expect: 'auto' }
}

function projectSave({ payload }) {
  const { name, icon = null, price, price_unit, stock, initial_stock, description = null } = payload
  return [{ ...targetOf(payload), value: { name, icon, price, price_unit, stock, initial_stock, description, disabled: false } }]
}

function projectRetire({ payload }, readValue) {
  const target = targetOf(payload)
  return readValue(target.entity, target.key) ? [{ ...target, value: { disabled: true } }] : null
}

export const definitions = [
  { type: 'product.save', prepare: prepareSave, project: projectSave, describeTargets },
  { type: 'product.retire', prepare: prepareRetire, project: projectRetire, describeTargets },
]
