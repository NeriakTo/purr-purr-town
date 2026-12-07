import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { authorizeAgent } from '../../db-v2/test-support/agent.js'
import { addAgentClass, setAgentLimits } from '../../db-v2/test-support/agent-fixtures.js'
import { useItem } from '../../db-v2/test-support/inventory.js'
import { addClass, adjustment } from '../../db-v2/test-support/operations.js'
import { retireProduct, saveProduct } from '../../db-v2/test-support/products.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { commitOperation } from '../../db-v2/test-support/schoolwork.js'
import { currency, setSetting } from '../../db-v2/test-support/settings.js'
import { purchase } from '../../db-v2/test-support/shop.js'
import { addLegacyTransaction, correct, reverse } from '../../db-v2/test-support/transactions.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'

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

  test('交易、商品、背包各自續頁，回傳購買與更正所需數值', async () => {
    const f = await fixture()
    const { classId, client, studentIds: [, second] } = f
    const tx = await commitOperation(client, adjustment(f, 500))
    const root = tx.result.transactions[0]
    const legacy = await addLegacyTransaction(client, { ...f, studentId: second }, { amount: 2.75 })
    await commitOperation(client, correct(classId, root, 500, 600))
    await commitOperation(client, setSetting(classId, 'currency', currency(7, 19)))
    const fish = saveProduct(classId, { name: '合成小魚', price_unit: 'fish', icon: '魚', description: '合成說明' })
    const cookie = saveProduct(classId, { name: '合成餅乾', price_unit: 'cookie' })
    for (const op of [fish, cookie]) await commitOperation(client, op)

    async function read(name, args) {
      const response = await f.call('get_' + name, args)
      expect(response.isError, response.content[0].text).toBeUndefined()
      return response.structuredContent
    }
    for (const [name, key] of [['transactions', 'transaction_id'], ['products', 'product_id'], ['backpacks', 'student_id']]) {
      const first = await read(name, { limit: 1 })
      expect(first.next_cursor).toEqual(expect.any(String))
      const next = await read(name, { limit: 1, cursor: first.next_cursor })
      expect(next.next_cursor).toBeNull()
      expect(next[name][0][key]).not.toBe(first[name][0][key])
    }
    const transaction = (await read('transactions', { student_id: f.studentId })).transactions
    expect(transaction).toEqual([{
      transaction_id: root, student_id: f.studentId, kind: 'adjust', amount: '500',
      occurred_at: expect.any(String), reason: '手動調整', rule_id: null, op_id: expect.any(String),
      effective_amount: '600', reversed: false, can_correct: true,
    }])
    await commitOperation(client, reverse(classId, root, 600))
    expect((await read('transactions', { student_id: f.studentId })).transactions).toMatchObject([
      { transaction_id: root, effective_amount: '0', reversed: true, can_correct: false },
    ])
    expect((await read('transactions', { student_id: second })).transactions).toMatchObject([
      { transaction_id: legacy, effective_amount: '2.75' },
    ])
    const { products } = await read('products')
    expect(products.find(p => p.name === '合成小魚')).toEqual({
      product_id: fish.payload.product_id, name: '合成小魚', icon: '魚', description: '合成說明',
      price: '3', price_unit: 'fish', stock: 3, initial_stock: 3, disabled: false, rev: 1,
      last_op_id: fish.op_id, price_points: '21',
    })
    expect(products.find(p => p.name === '合成餅乾').price_points).toBe('57')
    await commitOperation(client, adjustment(f, 100))
    const buys = products.map(p => purchase({ ...f, productId: p.product_id }, Number(p.price_points)))
    expect((await f.submit(buys)).receipts.map(r => r.code)).toEqual(['OK', 'OK'])
    const used = useItem(classId, buys[0].payload.item_id)
    await f.submit([used])
    expect((await read('backpacks', { student_id: f.studentId })).backpacks).toEqual([{
      student_id: f.studentId, seat_number: 1, balance: '22', items: expect.arrayContaining(buys.map((op, i) => ({
        item_id: op.payload.item_id, product_id: op.payload.product_id, product_name: products[i].name,
        status: i === 0 ? 'used' : 'held', rev: i === 0 ? 2 : 1, last_op_id: i === 0 ? used.op_id : op.op_id,
      }))),
    }])
    expect((await read('backpacks', { student_id: second })).backpacks).toEqual([
      { student_id: second, seat_number: 2, balance: '2.75', items: [] },
    ])
  })

  test('三支 SQL 讀取每次都驗有效雜湊、授權交集與執行角色', async () => {
    const { classId, client, pool, token } = await fixture()
    const hash = hashMcpToken(token)
    const tokenOnly = await addClass(client)
    const classOnly = await addClass(client)
    await authorizeAgent(client, classOnly.classId)
    const signatures = [
      ['mcp_get_transactions', 'text,text,text,text,text,integer', 'NULL, NULL, NULL'],
      ['mcp_get_products', 'text,text,text,integer', 'NULL'],
      ['mcp_get_backpacks', 'text,text,text,integer,text,integer', 'NULL, NULL, NULL'],
    ]
    await client.query('UPDATE ppt_web_state.mcp_tokens SET class_ids = array_append(class_ids, $2) WHERE token_hash = $1',
      [hash, tokenOnly.classId])
    for (const [name, types, pagination] of signatures) {
      const sql = 'SELECT * FROM ppt_agent.' + name + '($1, $2, ' + pagination + ', 10)'
      await pool.query(sql, [hash, classId])
      for (const target of [tokenOnly, classOnly]) {
        await expect(pool.query(sql, [hash, target.classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_CLASS_FORBIDDEN' })
      }
      await expect(pool.query(sql, ['0'.repeat(64), classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
      await client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = created_at WHERE token_hash = $1', [hash])
      await expect(pool.query(sql, [hash, classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
      await client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = NULL, revoked_at = now() WHERE token_hash = $1', [hash])
      await expect(pool.query(sql, [hash, classId])).rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
      await client.query('UPDATE ppt_web_state.mcp_tokens SET revoked_at = NULL WHERE token_hash = $1', [hash])
      const { rows } = await client.query(`
        SELECT has_function_privilege(role, $1, 'EXECUTE') AS allowed
        FROM unnest(ARRAY['ppt_web', 'ppt_agent', 'ppt_backup', 'public']) AS roles(role)
      `, ['ppt_agent.' + name + '(' + types + ')'])
      expect(rows.map(row => row.allowed)).toEqual([true, false, false, false])
    }
  })
})
