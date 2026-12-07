import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { actionLabel } from '../../../src/revamp/village-history/agent-history-model.js'
import { authorizeAgent } from '../../db-v2/test-support/agent.js'
import { addAgentClass, setAgentLimits } from '../../db-v2/test-support/agent-fixtures.js'
import { batchUndo } from '../../db-v2/test-support/batch-undo.js'
import { classSnapshot } from '../../db-v2/test-support/checks.js'
import { useItem } from '../../db-v2/test-support/inventory.js'
import { addClass, adjustment, submit as teacherSubmit, teacher } from '../../db-v2/test-support/operations.js'
import { addPayrollJob, payrollDay, payDuty, runPayroll, setDuty } from '../../db-v2/test-support/payroll.js'
import { retireProduct, saveProduct } from '../../db-v2/test-support/products.js'
import { agentSubmitAs } from '../../db-v2/test-support/roles.js'
import { commitOperation } from '../../db-v2/test-support/schoolwork.js'
import { currency, setSetting } from '../../db-v2/test-support/settings.js'
import { purchase } from '../../db-v2/test-support/shop.js'
import { addLegacyTransaction, correct, reverse } from '../../db-v2/test-support/transactions.js'
import { undo } from '../../db-v2/test-support/undo.js'
import { buildV2App } from '../app.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { createTestSession } from '../test-support/fixtures.js'
import { readJson } from '../test-support/read-json.js'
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

  async function fixture(count = 2, useHttp = false) {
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
    const origin = useHttp ? await app.listen({ host: '127.0.0.1', port: 0 }) : null

    async function call(name, args = {}) {
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
      const payload = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name, arguments: { class_id: target.classId, ...args },
      } }
      const response = origin
        ? await fetch(origin + '/mcp', { method: 'POST', headers, body: JSON.stringify(payload) })
        : await app.inject({ method: 'POST', url: '/mcp', headers, payload })
      expect(response.status ?? response.statusCode).toBe(200)
      const body = await response.json()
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

  async function teacherHistory(f) {
    const app = buildV2App({ pool: f.pool })
    onTestFinished(() => app.close())
    const token = await createTestSession(f.client, teacher.id)
    return async callId => {
      const { agent_batches } = await readJson({ app, token, target: f }, 'state')
      return agent_batches.find(batch => batch.batch_id === callId)
    }
  }

  test('單筆撤銷回傳老師與小野原操作的類型及精確差額', async () => {
    const f = await fixture()
    const { classId, client, studentId } = f
    const teacherPoints = adjustment(f, 50)
    teacherPoints.payload.reason = '合成加分理由'
    await commitOperation(client, teacherPoints)
    const product = saveProduct(classId, { name: '合成撤銷商品' })
    await commitOperation(client, product)
    const buy = purchase({ ...f, productId: product.payload.product_id })
    await commitOperation(client, buy)
    const ownPoints = adjustment(f, 2)
    expect((await f.submit([ownPoints])).receipts[0].code).toBe('OK')

    for (const [target, amount] of [[buy, 3], [teacherPoints, -50], [ownPoints, -2]]) {
      const { receipts: [receipt] } = await f.submit([undo(classId, target.op_id)])
      expect(receipt).toEqual({
        op_id: expect.any(String), status: 'committed', code: 'OK', class_seq: expect.any(Number), replayed: false,
        result: { target_type: target.type, reversal_amounts: [{ student_id: studentId, amount }], cancelled_proposal_count: 0 },
      })
    }
  })

  test.each(['payroll.run', 'duty.pay'])('撤銷 %s 回傳兩位學生的餘額變動', async (type) => {
    const f = await fixture()
    const { classId, client, studentIds } = f
    const duty = type === 'duty.pay'
    const jobId = await addPayrollJob(client, classId, studentIds, duty ? { salary: 10, cycle: 'daily' } : { salary: 10 })
    if (duty) {
      await commitOperation(client, setSetting(classId, 'dutyJobId', jobId))
      await commitOperation(client, setDuty(classId, payrollDay, studentIds))
    }
    const salary = await commitOperation(client, duty ? payDuty(classId, payrollDay) : runPayroll(classId, [jobId]))
    const { receipts: [receipt] } = await f.submit([undo(classId, salary.op_id)])
    expect(receipt.status).toBe('committed')
    expect(receipt.result).toEqual({
      target_type: type, cancelled_proposal_count: 0,
      reversal_amounts: studentIds.map(student_id => ({ student_id, amount: -10 })).sort((a, b) => a.student_id.localeCompare(b.student_id)),
    })
  })

  test('老師摘要列出發薪撤銷的兩位學生、差額及原操作者種類', async () => {
    const f = await fixture()
    const { classId, client, studentIds } = f
    const history = await teacherHistory(f)
    const jobId = await addPayrollJob(client, classId, studentIds, { salary: 10 })
    const salary = await commitOperation(client, runPayroll(classId, [jobId]))
    const undone = await f.submit([undo(classId, salary.op_id)])
    expect(undone.receipts[0].code).toBe('OK')
    const reversalAmounts = studentIds.map((id, index) => ({
      student: { id, seat: index + 1, name: '測試0' + (index + 1) }, amount: -10,
    }))
    expect(await history(undone.call_id)).toMatchObject({
      seats: [1, 2], op_count: 1, members: [{ committed: true, undo_targets: [{
        op_id: salary.op_id, type: 'payroll.run', by: 'teacher', student: null,
        reversal_amounts: expect.arrayContaining(reversalAmounts),
      }] }],
    })
  })

  test('小野撤銷老師後來改過的交易與已使用的購物，仍只收到衝突原因', async () => {
    const f = await fixture()
    const { classId, client } = f
    const { result: { transactions: [root] } } = await commitOperation(client, adjustment(f, 50))
    const correction = await commitOperation(client, correct(classId, root, 50, 42))
    await commitOperation(client, correct(classId, root, 42, 40))
    const product = saveProduct(classId, { name: '合成已使用商品' })
    await commitOperation(client, product)
    const buy = purchase({ ...f, productId: product.payload.product_id })
    await commitOperation(client, buy)
    await commitOperation(client, useItem(classId, buy.payload.item_id))
    const { receipts } = await f.submit([correction, buy].map(op => undo(classId, op.op_id)))
    expect(receipts.map(({ status, code, current }) => ({ status, code, current }))).toEqual(
      ['tx_changed_later', 'item_state_changed'].map(reason => ({
        status: 'rejected', code: 'UNDO_CONFLICT', current: { reason },
      })),
    )
  })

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

  test('交易商店的寫入與批次回覆僅含許可欄位，指定讀取回原值', async () => {
    const f = await fixture()
    const { classId, client, studentId } = f
    const markers = ['合成商品名稱記號', '合成圖示記號', '合成說明記號', '合成事由記號',
      '測試01', '合成批次備註記號', '合成教師名稱記號']
    const [name, icon, description, reason, studentName, note, teacherName] = markers
    await client.query('UPDATE ppt.students SET name = $1 WHERE class_id = $2 AND student_id = $3', [studentName, classId, studentId])
    await client.query('UPDATE ppt.classes SET teacher = $1 WHERE class_id = $2', [teacherName, classId])
    const adjustmentOp = adjustment(f, 50)
    adjustmentOp.payload.reason = reason
    const funded = await commitOperation(client, adjustmentOp)
    const root = funded.result.transactions[0]
    const change = correct(classId, root, 50, 40, { reason })
    const create = saveProduct(classId, { name, icon, description })
    const productId = create.payload.product_id
    const buy = purchase({ ...f, productId })
    const use = useItem(classId, buy.payload.item_id)
    const retire = retireProduct(classId, productId, 2)
    const ops = [change, create, buy, use, retire]
    async function checked(tool, args, hidden = markers) {
      const response = await f.call(tool, args)
      expect(response.isError, response.content[0].text).toBeUndefined()
      for (const marker of hidden) expect(JSON.stringify(response)).not.toContain(marker)
      return response.structuredContent
    }
    const send = ops => checked('submit_operations', { call_id: randomUUID(), note, ops: ops.map(entry) })
    const done = await send(ops)
    expect(done.receipts).toEqual(ops.map(op => ({
      op_id: op.op_id, status: 'committed', code: 'OK', class_seq: expect.any(Number), replayed: false,
    })))
    const stale = await send([correct(classId, root, 50, 0), saveProduct(classId, create.payload, { rev: 1 }),
      retireProduct(classId, productId, 1), purchase({ ...f, productId }), useItem(classId, buy.payload.item_id)])
    const productCurrent = {
      product_id: productId, rev: 3, last_op_id: retire.op_id,
      value: { disabled: true, price: 3, price_unit: 'point', stock: 2 },
    }
    expect(stale.receipts.map(({ code, current }) => ({ code, current }))).toEqual([
      { code: 'STALE_STATE', current: { transaction_id: root, effective_amount: 40 } },
      { code: 'STALE_STATE', current: productCurrent }, { code: 'STALE_STATE', current: productCurrent },
      { code: 'ENTITY_INACTIVE', current: undefined }, { code: 'ITEM_ALREADY_USED', current: undefined },
    ])
    const history = await checked('get_agent_batches')
    const members = history.batches.find(batch => batch.batch_id === done.call_id).members
    expect(members).toEqual([
      { op_id: change.op_id, status: 'committed', code: 'OK', can_undo: true, type: change.type, transaction_id: root },
      { op_id: create.op_id, status: 'committed', code: 'OK', can_undo: false, type: create.type, product_id: productId },
      { op_id: buy.op_id, status: 'committed', code: 'OK', can_undo: false, type: buy.type,
        student_id: studentId, product_id: productId, item_id: buy.payload.item_id },
      { op_id: use.op_id, status: 'committed', code: 'OK', can_undo: true, type: use.type, item_id: buy.payload.item_id },
      { op_id: retire.op_id, status: 'committed', code: 'OK', can_undo: false, type: retire.type, product_id: productId },
    ])
    expect((await send([undo(classId, buy.op_id)])).receipts[0]).toMatchObject({
      code: 'UNDO_CONFLICT', current: { reason: 'item_state_changed' },
    })
    expect((await send([batchUndo(classId, done.call_id, 5)])).receipts[0].code).toBe('OK')
    const products = await checked('get_products', {}, [studentName, note, teacherName])
    expect(products.products[0]).toMatchObject({ name, icon, description })
    const transactions = await checked('get_transactions', {}, [icon, description, studentName, note, teacherName])
    expect(transactions.transactions.find(row => row.transaction_id === root).reason).toBe(reason)
    await checked('get_backpacks', {}, [icon, description, studentName, note, teacherName])
  })

  test('交易商店保留業務與跨班拒絕，每筆存收據', async () => {
    const f = await fixture()
    const { classId, client } = f
    const foreign = await addClass(client)
    await client.query("UPDATE ppt.students SET name = '測試01' WHERE class_id = $1", [foreign.classId])
    const foreignProduct = saveProduct(foreign.classId, { name: '合成別班商品' })
    await commitOperation(client, foreignProduct)
    const foreignProductId = foreignProduct.payload.product_id
    const foreignRoot = (await commitOperation(client, adjustment(foreign, 20))).result.transactions[0]
    const foreignPurchase = purchase({ ...foreign, productId: foreignProductId })
    await commitOperation(client, foreignPurchase)
    const before = await classSnapshot(client, foreign.classId)
    const product = saveProduct(classId, { name: '合成本班商品' })
    await commitOperation(client, product)
    const productId = product.payload.product_id
    const cases = [
      [correct(classId, foreignRoot, 20, 2), 'NOT_FOUND'],
      [purchase({ ...f, productId, studentId: foreign.studentId }), 'NOT_FOUND'],
      [useItem(classId, foreignPurchase.payload.item_id), 'NOT_FOUND'],
      [saveProduct(classId, foreignProduct.payload, { rev: 2 }), 'STALE_STATE'],
      [retireProduct(classId, foreignProductId, 2), 'NOT_FOUND'],
    ]
    const root = (await commitOperation(client, adjustment(f, 50))).result.transactions[0]
    await commitOperation(client, reverse(classId, root, 50))
    const priceRead = await f.call('get_products')
    expect(priceRead.isError).toBeUndefined()
    const [{ price_points }] = priceRead.structuredContent.products
    await commitOperation(client, saveProduct(classId, { ...product.payload, price: 4 }, { rev: 1 }))
    const empty = saveProduct(classId, { name: '合成售完商品', stock: 0 })
    const retired = saveProduct(classId, { name: '合成停用商品' })
    await commitOperation(client, empty)
    await commitOperation(client, retired)
    await commitOperation(client, retireProduct(classId, retired.payload.product_id, 1))
    cases.push(
      [purchase({ ...f, productId }, Number(price_points)), 'PRICE_CHANGED'],
      [purchase({ ...f, productId: empty.payload.product_id }), 'OUT_OF_STOCK'],
      [purchase({ ...f, productId }, 4), 'INSUFFICIENT_BALANCE'],
      [purchase({ ...f, productId: retired.payload.product_id }), 'ENTITY_INACTIVE'],
      [correct(classId, root, 0, 2), 'TX_ALREADY_REVERSED'],
    )
    const { receipts } = await f.submit(cases.map(([op]) => op))
    expect(receipts.map(({ status, code }) => [status, code])).toEqual(cases.map(([, code]) => ['rejected', code]))
    for (const receipt of receipts.filter(row => row.code !== 'STALE_STATE')) expect(receipt).not.toHaveProperty('current')
    expect(receipts[3].current).toEqual({ product_id: foreignProductId, rev: 0, last_op_id: null, value: null })
    const { rows } = await client.query('SELECT op_id, code FROM ppt.operations WHERE class_id = $1 AND op_id = ANY($2)',
      [classId, cases.map(([op]) => op.op_id)])
    expect(new Map(rows.map(({ op_id, code }) => [op_id, code]))).toEqual(new Map(cases.map(([op, code]) => [op.op_id, code])))
    expect(await classSnapshot(client, foreign.classId)).toBe(before)
  })

  test('經 MCP HTTP 買後撤銷，背包、餘額、庫存復原且老師摘要可查', async () => {
    const f = await fixture(1, true)
    const history = await teacherHistory(f)
    const { client, classId, studentId } = f
    const funded = await commitOperation(client, adjustment(f, 100))
    const root = funded.result.transactions[0]
    const product = saveProduct(classId, { name: '合成小魚道具', price_unit: 'fish', icon: '魚', description: '合成原說明' })
    await commitOperation(client, setSetting(classId, 'currency', currency(7)))
    await commitOperation(client, product)
    const productId = product.payload.product_id
    const read = async (tool, args, key = tool) => {
      const result = await f.call('get_' + tool, args)
      expect(result.isError, result.content[0].text).toBeUndefined()
      return result.structuredContent[key]
    }
    const backpack = async () => (await read('backpacks', { student_id: studentId }))[0]
    const [before] = await read('products')
    expect(await backpack()).toMatchObject({ balance: '100', items: [] })
    const buy = purchase({ ...f, productId }, Number(before.price_points))
    const bought = await f.submit([buy])
    expect(bought.receipts[0].code).toBe('OK')
    expect((await read('products'))[0].stock).toBe(before.stock - 1)
    expect(await backpack()).toMatchObject({ balance: '79', items: [{ item_id: buy.payload.item_id, status: 'held' }] })
    const batches = await read('agent_batches', {}, 'batches')
    const recovered = batches.find(batch => batch.batch_id === bought.call_id).members
      .find(row => row.type === 'shop.purchase' && row.item_id === buy.payload.item_id)
    expect((await f.submit([undo(classId, recovered.op_id)])).receipts[0].code).toBe('OK')
    expect((await read('products'))[0].stock).toBe(before.stock)
    expect(await backpack()).toMatchObject({ balance: '100', items: [] })
    expect((await history(bought.call_id)).members).toMatchObject([{
      type: 'shop.purchase', result: 'undone', item_id: buy.payload.item_id, product: { id: productId, name: product.payload.name },
    }])
    const { rows } = await client.query('SELECT status FROM ppt.inventory_items WHERE class_id = $1 AND item_id = $2',
      [classId, buy.payload.item_id])
    expect(rows).toEqual([{ status: 'returned' }])

    const change = correct(classId, root, 100, 0)
    const corrected = await f.submit([change])
    expect(corrected.receipts[0].code).toBe('OK')
    const effected = async () => (await read('transactions')).find(row => row.transaction_id === root).effective_amount
    expect(await effected()).toBe('0')
    const reverted = await f.submit([undo(classId, change.op_id)])
    expect(reverted.receipts[0].code).toBe('OK')
    expect(await effected()).toBe('100')
    expect((await history(reverted.call_id)).members[0].undo_targets).toMatchObject([{ student: { id: studentId } }])
    expect(await history(corrected.call_id)).toMatchObject({ seats: [1], members: [{
      type: 'tx.correct', student: { id: studentId }, root_transaction_id: root, result: 'undone',
      transaction_id: expect.any(String), changes: [{ field: 'amount', before: 100, after: 0 }],
    }] })
    expect((await history(corrected.call_id)).members[0].transaction_id).not.toBe(root)
    const noChange = await f.submit([correct(classId, root, 100, 100)])
    expect((await history(noChange.call_id)).members).toMatchObject([{ changes: [], can_undo: true }])

    const [current] = await read('products')
    const edited = saveProduct(classId, { product_id: productId, name: product.payload.name, price_unit: 'fish' }, { rev: current.rev })
    const edit = await f.submit([edited])
    expect(edit.receipts[0].code).toBe('OK')
    expect((await history(edit.call_id)).members).toMatchObject([{
      product: { id: productId, name: product.payload.name }, result: 'correctable', can_undo: false,
      changes: [{ field: 'icon', before: '魚', after: null }, { field: 'description', before: '合成原說明', after: null }],
    }])
    await commitOperation(client, saveProduct(classId, product.payload, { rev: current.rev + 1 }))
    expect((await read('products'))[0]).toMatchObject({ icon: '魚', description: '合成原說明' })
  })

  test('老師摘要的撤銷資格吻合 OP-50，整批跳過商品並保留商品前後值', async () => {
    const f = await fixture()
    const history = await teacherHistory(f)
    const { classId, client, studentId } = f
    const root = (await commitOperation(client, adjustment(f, 50))).result.transactions[0]
    const product = saveProduct(classId, { name: '合成玩具', icon: '星', description: '合成舊說明' })
    const productId = product.payload.product_id
    const creation = await f.submit([product])
    const [created] = (await history(creation.call_id)).members
    expect(created).toMatchObject({ product: { id: productId, name: '合成玩具' }, can_undo: false })
    expect(created.changes).toEqual(Object.entries({
      name: '合成玩具', icon: '星', price: 3, price_unit: 'point', stock: 3,
      initial_stock: 3, description: '合成舊說明', disabled: false,
    }).map(([field, after]) => ({ field, after })))
    expect((await f.submit([undo(classId, product.op_id)])).receipts[0].code).toBe('NOT_UNDOABLE')
    const buy = purchase({ ...f, productId })
    const bought = await f.submit([buy])
    const use = useItem(classId, buy.payload.item_id)
    const used = await f.submit([use])
    expect(await history(used.call_id)).toMatchObject({ seats: [1], members: [{
      student: { id: studentId }, item_id: buy.payload.item_id, product: { id: productId, name: '合成玩具' }, can_undo: true,
    }] })
    expect((await history(bought.call_id)).members[0]).toMatchObject({ result: 'changed', can_undo: false })
    expect(await teacherSubmit(client, undo(classId, buy.op_id))).toMatchObject({
      code: 'UNDO_CONFLICT', current: { reason: 'item_state_changed' },
    })
    const undoUse = await f.submit([undo(classId, use.op_id)])
    expect(undoUse.receipts[0].code).toBe('OK')
    expect((await history(undoUse.call_id)).members[0].undo_targets).toMatchObject([{ student: { id: studentId } }])
    expect((await f.call('get_backpacks')).structuredContent.backpacks[0].items[0].status).toBe('held')
    const usedAgain = await f.submit([useItem(classId, buy.payload.item_id)])
    const laterUse = usedAgain.receipts[0].op_id
    // 準備道具現況已變回持有的資料，驗證原使用操作的撤銷資格。
    await client.query("UPDATE ppt.inventory_items SET status = 'held' WHERE class_id = $1 AND item_id = $2",
      [classId, buy.payload.item_id])
    expect((await history(usedAgain.call_id)).members[0]).toMatchObject({ result: 'changed', can_undo: false })
    expect((await f.submit([undo(classId, laterUse)])).receipts[0]).toMatchObject({
      code: 'UNDO_CONFLICT', current: { reason: 'item_state_changed' },
    })
    const change = correct(classId, root, 50, 40)
    const changed = await f.submit([change])
    await commitOperation(client, correct(classId, root, 40, 42))
    expect((await history(changed.call_id)).members[0]).toMatchObject({ result: 'changed', can_undo: false })
    expect((await f.submit([undo(classId, change.op_id)])).receipts[0]).toMatchObject({
      code: 'UNDO_CONFLICT', current: { reason: 'tx_changed_later' },
    })
    const mixedBuy = purchase({ ...f, productId })
    const edit = saveProduct(classId, { product_id: productId, name: '合成玩具', stock: 1, description: '' }, { rev: 3 })
    const mixed = await f.submit([mixedBuy, edit])
    expect(mixed.receipts.map(row => row.code)).toEqual(['OK', 'OK'])
    expect((await f.submit([batchUndo(classId, mixed.call_id, 2)])).receipts[0]).toMatchObject({
      code: 'OK', result: { items: [{ target_op_id: edit.op_id, code: 'NOT_UNDOABLE' }, { target_op_id: mixedBuy.op_id, code: 'OK' }] },
    })
    expect((await history(mixed.call_id)).members).toMatchObject([
      { type: 'shop.purchase', result: 'undone' },
      { type: 'product.save', result: 'correctable', can_undo: false, changes: [
        { field: 'icon', before: '星', after: null }, { field: 'description', before: '合成舊說明', after: '' },
      ] },
    ])
    const retired = await f.submit([retireProduct(classId, productId, 5)])
    expect((await history(retired.call_id)).members).toMatchObject([{
      type: 'product.retire', can_undo: false, changes: [{ field: 'disabled', before: false, after: true }],
    }])
    const reopened = await f.submit([saveProduct(classId, { ...product.payload, stock: 2, description: '' }, { rev: 6 })])
    expect((await history(reopened.call_id)).members).toMatchObject([{
      type: 'product.save', changes: expect.arrayContaining([{ field: 'disabled', before: true, after: false }]),
    }])
    const same = await f.submit([saveProduct(classId, { ...product.payload, stock: 2, description: '' }, { rev: 7 })])
    const [sameMember] = (await history(same.call_id)).members
    expect(sameMember.changes).toContainEqual({ field: 'name', before: '合成玩具', after: '合成玩具' })
    expect(actionLabel(sameMember)).toBe('改商品')
    const teacherBuy = purchase({ ...f, productId })
    await commitOperation(client, teacherBuy)
    const { receipts } = await f.submit([undo(classId, teacherBuy.op_id)])
    expect(receipts).toMatchObject([{ status: 'committed', code: 'OK' }])
    const { rows } = await client.query(`
      SELECT item.status, account.balance::float8 AS balance
      FROM ppt.inventory_items AS item JOIN ppt.accounts AS account USING (class_id, student_id)
      WHERE item.class_id = $1 AND item.item_id = $2
    `, [classId, teacherBuy.payload.item_id])
    expect(rows).toEqual([{ status: 'returned', balance: 39 }])
  })

  test('村莊歷史用白話區分交易商店動作及新增與改商品', () => {
    const labels = {
      'tx.correct': '更正點數', 'shop.purchase': '購買商品', 'inventory.use': '使用道具',
      'product.save': '新增商品', 'product.retire': '停用商品',
    }
    for (const [type, label] of Object.entries(labels)) expect(actionLabel({ type })).toBe(label)
    expect(actionLabel({ type: 'product.save', changes: [{ field: 'description', before: null, after: '' }] })).toBe('改商品')
  })

  test('老師摘要保留被拒購買與商品異動所指的本班商品', async () => {
    const f = await fixture()
    const history = await teacherHistory(f)
    const product = saveProduct(f.classId, { name: '合成版本商品' })
    await commitOperation(f.client, product)
    const productId = product.payload.product_id
    const buy = purchase({ ...f, productId })
    const stale = retireProduct(f.classId, productId, 99)
    const result = await f.submit([buy, stale])
    expect(result.receipts.map(row => row.code)).toEqual(['INSUFFICIENT_BALANCE', 'STALE_STATE'])
    expect((await history(result.call_id)).members).toMatchObject([
      { item_id: buy.payload.item_id, product: { id: productId, name: product.payload.name }, result: 'not_committed' },
      { product: { id: productId, name: product.payload.name }, result: 'not_committed' },
    ])
  })

  test('整批撤銷逐筆跳過使用狀態改變或後來沖回的成員', async () => {
    const f = await fixture()
    const history = await teacherHistory(f)
    const { classId, client } = f
    const first = (await commitOperation(client, adjustment(f, 50))).result.transactions[0]
    const second = (await commitOperation(client, adjustment(f, 20))).result.transactions[0]
    const product = saveProduct(classId, { name: '合成批次商品' })
    await commitOperation(client, product)
    const buy = purchase({ ...f, productId: product.payload.product_id })
    const conflicted = correct(classId, first, 50, 40)
    const undoable = correct(classId, second, 20, 30)
    const batch = await f.submit([buy, conflicted, undoable])
    expect(batch.receipts.map(row => row.code)).toEqual(['OK', 'OK', 'OK'])
    await commitOperation(client, useItem(classId, buy.payload.item_id))
    await commitOperation(client, reverse(classId, first, 40))
    const result = await f.submit([batchUndo(classId, batch.call_id, 3)])
    expect(result.receipts[0]).toMatchObject({ code: 'OK', result: { items: [
      { target_op_id: undoable.op_id, code: 'OK' },
      { target_op_id: conflicted.op_id, code: 'UNDO_CONFLICT', reason: 'tx_changed_later' },
      { target_op_id: buy.op_id, code: 'UNDO_CONFLICT', reason: 'item_state_changed' },
    ] } })
    expect((await history(batch.call_id)).members.map(row => [row.result, row.can_undo])).toEqual([
      ['changed', false], ['changed', false], ['undone', false],
    ])
  })
})
