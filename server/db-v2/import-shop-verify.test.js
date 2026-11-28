import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass, verifyImportedClass } from './import/index.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { fixtureProduct, shopSource } from './test-support/import-shop-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班商品與背包核對', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function prepare() {
    const source = shopSource()
    source.data.settings.shop.products.push(fixtureProduct({ id: 'unused' }))
    const converted = convertForImport(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    return { converted, classId: result.class_id, counts: result.counts }
  }

  it('價格以數值核對，尾端零與原價相等', async () => {
    const { converted, classId, counts } = await prepare()
    const { id: productId } = converted.rows.products[0]
    await owner.query('UPDATE ppt.products SET price = 2.000 WHERE class_id = $1 AND product_id = $2', [classId, productId])
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: true, checked: { ...counts, products: 2, inventory_items: 2 }, mismatches: [],
    })
  })

  it('兩表竄改、少列、多列各用完整主鍵定位', async () => {
    const { converted, classId, counts } = await prepare()
    const [firstProduct, unused] = converted.rows.products
    const [keptItem, removedItem] = converted.rows.inventory_items
    await owner.query('UPDATE ppt.products SET price = 2.25 WHERE class_id = $1 AND product_id = $2', [classId, firstProduct.id])
    await owner.query('DELETE FROM ppt.products WHERE class_id = $1 AND product_id = $2', [classId, unused.id])
    await owner.query("INSERT INTO ppt.products (class_id, product_id, name, price, price_unit) VALUES ($1, 'extra-product', '測試', 1, 'point')", [classId])
    await owner.query("UPDATE ppt.inventory_items SET product_icon = '○', status = 'used' WHERE class_id = $1 AND item_id = $2", [classId, keptItem.id])
    await owner.query('DELETE FROM ppt.inventory_items WHERE class_id = $1 AND item_id = $2', [classId, removedItem.id])
    await owner.query(`
      INSERT INTO ppt.inventory_items (class_id, item_id, student_id, product_id, product_name)
      VALUES ($1, 'extra-item', $2, $3, '測試')
    `, [classId, keptItem.student_id, firstProduct.id])

    const product = (productId, kind, field = null) => ({
      table: 'products', key: { class_id: classId, product_id: productId }, kind, field,
    })
    const item = (itemId, kind, field = null) => ({
      table: 'inventory_items', key: { class_id: classId, item_id: itemId }, kind, field,
    })
    const actual = await verifyImportedClass(owner, converted, importOptions)
    expect(actual).toMatchObject({ ok: false, checked: { ...counts, products: 1, inventory_items: 1 } })
    expect(actual.mismatches).toHaveLength(7)
    expect(actual.mismatches).toEqual(expect.arrayContaining([
      product(firstProduct.id, 'different', 'price'), product(unused.id, 'missing'), product('extra-product', 'extra'),
      item(keptItem.id, 'different', 'product_icon'), item(keptItem.id, 'different', 'status'),
      item(removedItem.id, 'missing'), item('extra-item', 'extra'),
    ]))
  })
})
