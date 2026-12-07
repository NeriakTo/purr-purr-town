import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass, setAgentLimits } from '../../db-v2/test-support/agent-fixtures.js'
import { useItem } from '../../db-v2/test-support/inventory.js'
import { adjustment } from '../../db-v2/test-support/operations.js'
import { retireProduct, saveProduct } from '../../db-v2/test-support/products.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { commitOperation } from '../../db-v2/test-support/schoolwork.js'
import { purchase } from '../../db-v2/test-support/shop.js'
import { addLegacyTransaction, correct } from '../../db-v2/test-support/transactions.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'

const entry = ({ op_id, type, payload, expect }) => ({
  op_id, type, payload, ...(expect && { expect }),
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野交易與商店', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture(count = 2) {
    const { client } = database
    const target = await addAgentClass(client, count)
    await client.query(
      "UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [target.classId],
    )
    const pool = database.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成交易商店', '--class', target.classId], value => { token = value })
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())

    async function call(name, args = {}) {
      const response = await app.inject({
        method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + token },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name, arguments: { class_id: target.classId, ...args },
        } },
      })
      expect(response.statusCode).toBe(200)
      const body = response.json()
      expect(body.error).toBeUndefined()
      return body.result
    }

    async function submit(ops, extra = {}) {
      const result = await call('submit_operations', { call_id: randomUUID(), ops: ops.map(entry), ...extra })
      expect(result.isError, result.content[0].text).toBeUndefined()
      return result.structuredContent
    }

    return { ...target, client, pool, token, call, submit }
  }

  test('五種操作從 MCP 成立，舊入口維持拒絕', async () => {
    const f = await fixture()
    await setAgentLimits(f.client, f.classId, { max_points_per_tx: 2 })
    const funded = await commitOperation(f.client, adjustment(f, 35))
    const root = funded.result.transactions[0]
    const legacy = await addLegacyTransaction(f.client, f, { amount: 0.75 })
    const create = saveProduct(f.classId, { name: '合成商品', icon: '星星', description: '合成說明' })
    const productId = create.payload.product_id
    const buy = purchase({ ...f, productId })
    const ops = [
      correct(f.classId, root, 35, 40), correct(f.classId, legacy, 0.75, 1), create, buy,
      useItem(f.classId, buy.payload.item_id), saveProduct(f.classId, {
        product_id: productId, name: '合成改名', description: '',
      }, { rev: 2 }),
      retireProduct(f.classId, productId, 3),
      saveProduct(f.classId, { product_id: productId, name: '合成重新上架' }, { rev: 4 }),
    ]
    const oldEntries = ops.map(op => ({ ...entry(op), op_id: randomUUID() }))
    const old = await agentSubmitAs(f.client, f.classId, oldEntries)
    expect(old.receipts.map(({ code }) => code)).toEqual(ops.map(() => 'FORBIDDEN_ROLE'))
    const response = await f.submit(ops)
    expect(response.receipts.map(({ code }) => code)).toEqual(ops.map(() => 'OK'))
    const { rows } = await f.client.query(
      'SELECT name, disabled, icon, description FROM ppt.products WHERE class_id = $1 AND product_id = $2',
      [f.classId, productId],
    )
    expect(rows).toEqual([{ name: '合成重新上架', disabled: false, icon: null, description: null }])
  })

  test('交易與商品工具參數接受小數基準並拒絕錯誤欄位及型別', async () => {
    const f = await fixture()
    const funded = await commitOperation(f.client, adjustment(f, 5))
    const root = funded.result.transactions[0]
    const product = saveProduct(f.classId, { name: '合成小數商品' })
    await commitOperation(f.client, product)
    const productId = product.payload.product_id
    await f.client.query('UPDATE ppt.products SET price = 1.25 WHERE class_id = $1 AND product_id = $2', [f.classId, productId])
    const buy = purchase({ ...f, productId }, 1.25)
    const correction = correct(f.classId, root, 5, 100000)
    const withPayload = (op, fields) => ({ ...op, payload: { ...op.payload, ...fields } })
    const retire = retireProduct(f.classId, productId, 1)
    for (const invalid of [
      withPayload(correction, { new_amount: 100001 }), withPayload(correction, { new_amount: -100001 }),
      withPayload(correction, { reason: '長'.repeat(101) }), withPayload(correction, { expect_effective_amount: '5' }),
      { ...correction, expect: { rev: 1 } }, withPayload(buy, { expect_price_points: -1 }),
      withPayload(buy, { expect_price_points: '1.25' }), withPayload(buy, { item_id: '非第四版' }),
      withPayload(product, { name: '長'.repeat(101) }), withPayload(product, { stock: 1.5 }),
      withPayload(product, { price: -1 }), withPayload(product, { initial_stock: 100001 }),
      withPayload(product, { icon: null }), withPayload(product, { price_unit: '合成幣' }),
      { ...product, expect: null }, { ...retire, expect: null }, withPayload(retire, { disabled: true }),
      withPayload(useItem(f.classId, buy.payload.item_id), { product_id: productId }),
    ]) {
      const result = await f.call('submit_operations', { call_id: randomUUID(), ops: [entry(invalid)] })
      expect(result).toMatchObject({ isError: true, content: [{ text: '工具參數不合法' }] })
    }
    const { receipts } = await f.submit([buy, correction])
    expect(receipts.map(({ code }) => code)).toEqual(['OK', 'OK'])
  })
})
