import { expect } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE, FIRST, NOW, row, SECOND, student } from './passport-fixture.js'

export const PRODUCT = 'test-product'
export const NAME = '測試商品01'
export const LONG = '測試商品說明'.repeat(38)
export const good = row('product', { product_id: PRODUCT }, {
  name: NAME, icon: '🎫', price: 2, price_unit: 'fish', description: LONG,
  stock: 4, initial_stock: 4, disabled: false,
})
export const sold = row('product', { product_id: 'test-sold' }, {
  ...good.value, name: '測試商品02', price_unit: 'point', price: 0, stock: 0, description: '',
})
export const funds = (id, balance, rev = 1) => row('account', { student_id: id }, { balance, total_earned: 350 }, rev)
const setting = (key, value) => row('setting', { key }, { value })
export const additions = [
  funds(FIRST, 300, 2), funds(SECOND, 0, 2),
  student(2, { enrollment_status: 'home_study' }), student(3, { enrollment_status: 'transferred' }),
  student(4, { enrollment_status: 'archived' }),
  setting('shopMeta', { name: '測試商店', icon: '🧺' }),
  setting('currency', { base: { name: '測試點', icon: '💎' },
    tier1: { name: '測試魚', rate: 50, icon: '🐟' }, tier2: { name: '測試餅', rate: 500, icon: '🍪' } }),
  row('inventory_item', { item_id: 'test-same-name' }, { student_id: FIRST, product_name: NAME, status: 'held' }),
  row('inventory_item', { item_id: 'test-other' }, { student_id: SECOND, product_name: NAME, status: 'held' }),
]

const stateKey = ({ entity, key }) => JSON.stringify([entity, key])
const result = transactions => ({ noop: false, transactions, effects_added: [], effects_reversed: [] })
const rejected = (op, code) => ({ op_id: op.op_id, status: 'rejected', code, replayed: false,
  warnings: [], committed_at: null, class_seq: null, result: result([]), changes: [] })
function gate() {
  let release
  const wait = new Promise(resolve => { release = resolve })
  return { wait, release }
}

export async function shopServer(context, origin, { empty = false, seed = [] } = {}) {
  const actual = new URL(origin)
  expect(actual.hostname).toBe('127.0.0.1')
  const requests = []
  const submitted = []
  const reads = []
  const ledger = []
  const operations = []
  const changes = []
  const saved = new Map()
  const rows = new Map([...DEMO_ROWS, ...additions, ...empty ? [] : [good, sold], ...seed].map(entry => [stateKey(entry), entry]))
  const initial = [...rows.values()]
  let sequence = 1
  let submitGate
  let readGate
  let nextCode
  let failure
  let lose = false
  let unknown = false
  const current = (entity, key) => rows.get(stateKey({ entity, key }))
  function store(entry) {
    rows.set(stateKey(entry), entry)
    changes.push({ sequence, entry })
  }
  function replace(op, entity, key, patch) {
    const previous = current(entity, key)
    const updated = { entity, key, value: { ...previous?.value, ...patch },
      rev: (previous?.rev ?? 0) + 1, last_op_id: op.op_id }
    store(updated)
    return { ...updated, prev_rev: previous?.rev ?? 0, prev_value: previous?.value ?? null }
  }
  function apply(op) {
    if (saved.has(op.op_id)) return { ...saved.get(op.op_id), replayed: true }
    if (nextCode && op.type === 'shop.purchase') {
      const denial = rejected(op, nextCode)
      nextCode = undefined
      saved.set(op.op_id, denial)
      return denial
    }
    sequence++
    let edits = []
    const transactions = []
    const payload = op.payload
    function addTransaction(student_id, kind, amount, reason, ancestry = {}) {
      const transaction_id = 'test-transaction-' + sequence
      ledger.push({ transaction_id, student_id, kind, amount, reason, op_id: op.op_id,
        origin: 'op', status: 'active', earned_delta: 0,
        class_seq: sequence, occurred_at: NOW, effective_at: NOW, ...ancestry })
      transactions.push(transaction_id)
      return transaction_id
    }
    if (op.type === 'shop.purchase') {
      const { student_id, product_id, item_id, expect_price_points } = payload
      const key = { product_id }
      const product = current('product', key).value
      const account = current('account', { student_id }).value
      const transaction = addTransaction(student_id, 'shop_purchase', -expect_price_points, '購買' + product.name)
      edits = [
        replace(op, 'account', { student_id }, { balance: account.balance - expect_price_points }),
        replace(op, 'product', key, { stock: product.stock - 1 }),
        replace(op, 'inventory_item', { item_id }, { student_id, product_id, product_name: product.name,
          product_icon: product.icon, purchase_transaction_id: transaction, status: 'held' }),
      ]
    } else if (op.type === 'product.save' || op.type === 'product.retire') {
      const { product_id, ...value } = payload
      edits = [replace(op, 'product', { product_id }, op.type === 'product.retire' ? { disabled: true } : { ...value, disabled: false })]
    } else if (op.type === 'op.undo') {
      const original = operations.find(entry => entry.op_id === payload.target_op_id)
      const { student_id, product_id, item_id, expect_price_points } = original.payload
      const account = current('account', { student_id }).value
      const product = current('product', { product_id }).value
      const source = ledger.find(entry => entry.op_id === original.op_id)
      addTransaction(student_id, 'reversal', expect_price_points, '退貨', { root_transaction_id: source.transaction_id })
      edits = [
        replace(op, 'account', { student_id }, { balance: account.balance + expect_price_points }),
        replace(op, 'product', { product_id }, { stock: product.stock + 1 }),
        replace(op, 'inventory_item', { item_id }, { status: 'returned' }),
      ]
    } else if (op.type === 'inventory.use') {
      const key = { item_id: payload.item_id }
      const item = current('inventory_item', key).value
      addTransaction(item.student_id, 'item_use', 0, '使用' + item.product_name)
      edits = [replace(op, 'inventory_item', key, { status: 'used' })]
    } else if (op.type === 'setting.set') {
      edits = [replace(op, 'setting', { key: payload.key }, { value: payload.value })]
    }
    const receipt = { op_id: op.op_id, status: 'committed', code: 'OK', replayed: false, warnings: [],
      class_seq: sequence, committed_at: NOW, result: result(transactions), changes: edits }
    operations.push({ op_id: op.op_id, type: op.type, payload, class_seq: sequence, actor_kind: 'teacher',
      committed_at: NOW, client_time: op.client_time })
    saved.set(op.op_id, receipt)
    return receipt
  }
  await context.route(actual.origin + '/api/v2/**', async route => {
    const url = new URL(route.request().url())
    expect(url.hostname).toBe('127.0.0.1')
    const path = url.pathname
    const body = route.request().postDataJSON()
    requests.push(path)
    const send = json => route.fulfill({ json: { server_time: NOW, ...json } })
    if (path === '/api/v2/auth/pin') {
      const { salt, hash, iterations } = body
      return send({ pin: { status: 'set', salt, hash, iterations } })
    }
    if (path.endsWith('/read/classes')) return send({ classes: [
      { class_id: DEMO_SCOPE.classId, class_seq: sequence, rev: 1, value: DEMO_ROWS[0].value, last_export_at: null },
    ] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      reads.push(body)
      await readGate?.wait
      if (failure) return route.abort()
      const full = path.endsWith('/state')
      const own = body.class_id === DEMO_SCOPE.classId
      const since = body.since_seq ?? 0
      const latest = changes.filter(change => change.sequence > since).map(change => change.entry)
      const entries = list => own ? list : []
      return send({ class_id: body.class_id, class_seq: own ? sequence : 1, legacy_effects: [], payroll: [], agent_batches: [],
        rows: entries(full ? [...rows.values()] : [...new Map(latest.map(entry => [stateKey(entry), entry])).values()]),
        ...(full ? { transactions: { items: entries(ledger), next: null }, operations: { items: entries(operations), next: null } }
          : { full: false, since_seq: since, transactions: entries(ledger.filter(tx => tx.class_seq > since)),
            operations: entries(operations.filter(op => op.class_seq > since)) }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    submitted.push(...body.ops)
    await submitGate?.wait
    if (unknown) return route.abort()
    const receipts = body.ops.map(apply)
    if (lose) {
      lose = false
      unknown = true
      failure = true
      return route.abort()
    }
    return send({ receipts, class_seq: sequence })
  })
  return {
    requests, submitted, initial, ledger, reads,
    product: () => current('product', { product_id: PRODUCT }),
    receipt: id => saved.get(id),
    hold() { submitGate = gate() },
    release() { submitGate?.release(); submitGate = undefined },
    holdRead() { readGate = gate() },
    releaseRead() { readGate?.release(); readGate = undefined },
    reject(code) { nextCode = code },
    loseReply() { lose = true },
    connect(value) { failure = !value; unknown = !value },
    foreign(entry) { sequence++; store(entry) },
  }
}
