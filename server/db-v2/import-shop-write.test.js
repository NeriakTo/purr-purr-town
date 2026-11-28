import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { commitClass } from './test-support/class-create.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importOptions, importSource } from './test-support/import-fixtures.js'
import { fixtureProduct, shopMarkers, shopSource } from './test-support/import-shop-fixtures.js'
import { useItem } from './test-support/inventory.js'
import { submit } from './test-support/operations.js'
import { retireProduct, saveProduct } from './test-support/products.js'
import { connectAsRole } from './test-support/roles.js'
import { purchase } from './test-support/shop.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班商品與背包寫入及操作', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importShop(classStatus = 'active') {
    const converted = convertForImport(shopSource())
    expect(converted.errors).toEqual([])
    const result = await importConvertedClass(owner, converted, { ...importOptions, classStatus })
    expect(result).toMatchObject({ status: 'imported', counts: { products: 1, inventory_items: 2 } })
    return {
      classId: result.class_id,
      studentId: converted.rows.students[0].id,
      productId: converted.rows.products[0].id,
      itemId: converted.rows.inventory_items[0].id,
    }
  }

  it('先設定、再商品、後背包，直接寫入購買快照且保留庫存與點數', async () => {
    const source = shopSource()
    source.data.settings.storeItems = [fixtureProduct({ id: 'ignored', stock: 10 })]
    const converted = convertForImport(source)
    expect(converted.errors).toEqual([])
    const writes = []
    const client = {
      query(sql, args) {
        const table = sql.match(/INSERT INTO ppt\.(\w+)/)?.[1]
        if (table) writes.push(table)
        return owner.query(sql, args)
      },
    }
    const result = await importConvertedClass(client, converted, importOptions)
    const classId = result.class_id
    expect(result).toMatchObject({ status: 'imported', counts: { products: 1, inventory_items: 2 } })
    expect(writes.slice(-4)).toEqual(['settings_entries', 'products', 'inventory_items', 'jobs'])
    const { rows: products } = await owner.query('SELECT * FROM ppt.products WHERE class_id = $1', [classId])
    expect(products).toEqual([{
      class_id: classId, product_id: converted.rows.products[0].id, name: shopMarkers.name,
      icon: '☆', description: shopMarkers.description, price: '2', price_unit: 'fish', stock: 4,
      initial_stock: 9, disabled: false, rev: 1, last_op_id: null,
    }])
    const { rows: items } = await owner.query('SELECT * FROM ppt.inventory_items WHERE class_id = $1', [classId])
    expect(items).toHaveLength(2)
    expect(items).toEqual(expect.arrayContaining(converted.rows.inventory_items.map((row, index) => ({
      class_id: classId, item_id: row.id, student_id: row.student_id, product_id: row.product_id,
      product_name: index === 0 ? shopMarkers.snapshot : '', product_icon: index === 0 ? '◇' : '🎁',
      purchase_transaction_id: null, status: 'held', rev: 1, last_op_id: null,
    }))))
    const { rows: accounts } = await owner.query('SELECT balance, total_earned FROM ppt.accounts WHERE class_id = $1', [classId])
    expect(accounts).toEqual([{ balance: '100', total_earned: '100' }])
  })

  it('六項匯入預設內容與建班相同，六個商品編號等於 SQL 算法', async () => {
    const converted = convertForImport(importSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { products: 6, inventory_items: 0 } })
    const classId = result.class_id
    const fresh = await commitClass(owner)
    const payload = `
      SELECT name, icon, description, price, price_unit, stock, initial_stock, disabled, rev
      FROM ppt.products WHERE class_id = $1 ORDER BY price
    `
    expect((await owner.query(payload, [classId])).rows).toEqual((await owner.query(payload, [fresh.classId])).rows)
    const codes = ['prod_homework_off', 'prod_nap_free', 'prod_nap_read', 'prod_nap_game', 'prod_nap_camp', 'prod_nap_tablet']
    const { rows: expected } = await owner.query(`
      SELECT ppt.class_default_id($1, 'product', code) AS product_id, NULL::text AS last_op_id
      FROM unnest($2::text[]) AS item(code)
    `, [classId, codes])
    const { rows: actual } = await owner.query(`
      SELECT product_id, last_op_id FROM ppt.products WHERE class_id = $1 ORDER BY price
    `, [classId])
    expect(actual).toEqual(expected)
  })

  it.each([
    ['不存在', 'ORPHAN_PRODUCT', 'NOT_READY_FOR_IMPORT', source => { source.data.students[0].inventory[0].itemId = 'missing-product' }],
    ['被略過', null, 'IGNORED_INVENTORY_PRODUCT', source => {
      source.data.settings.storeItems = source.data.settings.shop.products
      source.data.settings.shop.products = []
    }],
  ])('背包指到%s的商品時整班零列', async (_label, converterError, importError, change) => {
    const source = shopSource()
    change(source)
    const converted = convertForImport(source)
    expect(converted.errors.map(error => error.code)).toEqual(converterError ? [converterError] : [])
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({
      status: 'rejected', counts: {}, errors: expect.arrayContaining([expect.objectContaining({ code: importError })]),
    })
    await expectNoClassRows(owner, result.class_id)
  })

  it('背包批寫中途失敗時退回已寫入的商品及班級', async () => {
    const converted = convertForImport(shopSource())
    const client = {
      async query(sql, args) {
        const result = await owner.query(sql, args)
        if (sql.includes('INSERT INTO ppt.inventory_items (')) throw new Error('合成背包批寫失敗')
        return result
      },
    }
    await expect(importConvertedClass(client, converted, importOptions)).rejects.toThrow('合成背包批寫失敗')
    await expectNoClassRows(owner, converted.rows.classes[0].id)
  })

  it.each(['active', 'archived'])('%s 班接上 OP-31 及 OP-32', async classStatus => {
    const target = await importShop(classStatus)
    const { classId, studentId, itemId } = target
    const buy = purchase(target, 26)
    const use = useItem(classId, itemId)
    const active = classStatus === 'active'
    const expected = active ? { status: 'committed', code: 'OK' } : { status: 'rejected', code: 'CLASS_ARCHIVED' }
    expect(await submit(owner, buy)).toMatchObject(expected)
    expect(await submit(owner, use)).toMatchObject(expected)
    const { rows: [account] } = await owner.query(
      'SELECT balance, total_earned FROM ppt.accounts WHERE class_id = $1 AND student_id = $2', [classId, studentId],
    )
    expect(account).toEqual({ balance: active ? '74' : '100', total_earned: '100' })
    const { rows: [product] } = await owner.query('SELECT stock FROM ppt.products WHERE class_id = $1', [classId])
    expect(product.stock).toBe(active ? 3 : 4)
    const { rows: [legacyItem] } = await owner.query(
      'SELECT status, purchase_transaction_id FROM ppt.inventory_items WHERE class_id = $1 AND item_id = $2', [classId, itemId],
    )
    expect(legacyItem).toEqual({ status: active ? 'used' : 'held', purchase_transaction_id: null })
    const { rows: ledger } = await owner.query(`
      SELECT kind, amount FROM ppt.transactions
      WHERE class_id = $1 AND kind IN ('shop_purchase', 'item_use') ORDER BY kind
    `, [classId])
    expect(ledger).toEqual(active ? [{ kind: 'item_use', amount: '0' }, { kind: 'shop_purchase', amount: '-26' }] : [])
  })

  it('OP-33 更新與 OP-34 停用後可照常使用既有背包物品', async () => {
    const { classId, productId, itemId } = await importShop()
    const contents = 'SELECT * FROM ppt.inventory_items WHERE class_id = $1 ORDER BY item_id'
    const before = (await owner.query(contents, [classId])).rows
    const save = saveProduct(classId, { product_id: productId, name: '測試新名稱', icon: '○' }, { rev: 1 })
    expect(await submit(owner, save)).toMatchObject({ status: 'committed', code: 'OK' })
    expect(await submit(owner, retireProduct(classId, productId, 2))).toMatchObject({ status: 'committed', code: 'OK' })
    const { rows } = await owner.query('SELECT name, icon, disabled, rev FROM ppt.products WHERE class_id = $1', [classId])
    expect(rows).toEqual([{ name: '測試新名稱', icon: '○', disabled: true, rev: 3 }])
    expect((await owner.query(contents, [classId])).rows).toEqual(before)
    expect(await submit(owner, useItem(classId, itemId))).toMatchObject({ status: 'committed', code: 'OK' })
  })
})
