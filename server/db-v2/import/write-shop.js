import { insertRows } from './write-schoolwork.js'

export const productColumns = [
  'class_id', 'product_id', 'name', 'icon', 'description', 'price', 'price_unit', 'stock',
  'initial_stock', 'disabled', 'rev', 'last_op_id',
]
export const inventoryColumns = [
  'class_id', 'item_id', 'student_id', 'product_id', 'product_name', 'product_icon',
  'purchase_transaction_id', 'status', 'rev', 'last_op_id',
]

export async function insertShop(client, plan) {
  const products = await insertRows(client, 'products', productColumns, plan.products)
  const inventory_items = await insertRows(client, 'inventory_items', inventoryColumns, plan.inventory_items)
  return { products, inventory_items }
}
