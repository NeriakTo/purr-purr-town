import { DEMO_ROWS, DEMO_SCOPE, FIRST, NOW, SAMPLE, row, submission, task } from './passport-fixture.js'

const current = '2026-11-15T01:00:00Z'
const earlier = '2026-10-24T16:00:00Z'
const student_id = FIRST
const account = { student_id }
const standardResult = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
export const wallet = '藍星道具'
export const ruleName = '整理觀察簿'
export const rules = [
  row('rule', { rule_id: 'club-plus' }, { kind: 'manual', category: '小隊', name: ruleName, amount: 10 }),
  row('rule', { rule_id: 'club-minus' }, { kind: 'manual', category: '小隊', name: '漏收材料', amount: -6 }),
  row('rule', { rule_id: 'room-plus' }, { kind: 'manual', category: '教室', name: '整理畫具', amount: 5 }),
]
export const bank = (balance, rev = 2) => row('account', account, { balance, total_earned: balance + 40 }, rev)
export const itemRow = status => row('inventory_item', { item_id: 'sky-a' }, {
  ...account, status, product_id: 'sky', product_name: wallet, purchase_transaction_id: 'buy',
}, status === 'used' ? 2 : 1)
const old = { status: 'used', product_name: wallet, product_id: 'sky', ...account }
export const rows = [...SAMPLE, ...rules, bank(54), itemRow('used'),
  row('inventory_item', { item_id: 'sky-legacy' }, old),
  row('inventory_item', { item_id: 'no-purchase-op' }, {
    ...old, status: 'held', purchase_transaction_id: 'buy-unmatched',
  }),
  row('setting', { key: 'semesterPeriods' }, { value: {
    midterm: { start: '2026-10-25', end: '2026-11-01' }, final: { start: '2026-11-15', end: '2026-11-15' },
  } }),
  row('confirmation', { confirmation_id: 'proposal' }, { ...account, task_id: 'history', status: 'confirmed' }),
  { ...submission('math', 'missing'), rev: 2 },
  task('history-done', '測試已完成作業', '2026-10-26'), submission('history-done', 'on_time'),
]

function tx(transaction_id, class_seq, amount, kind, reason, extra = {}) {
  return { transaction_id, class_seq, ...account, amount, earned_delta: amount, kind, reason,
    effective_at: current, occurred_at: current, origin: 'op', op_id: 'op-' + transaction_id, ...extra }
}
export const transactions = [
  tx('opening', null, 200, 'migration_opening_adjustment', '轉換期初調整', { origin: 'migration', op_id: null, effective_at: null, occurred_at: earlier, earned_delta: 0 }),
  tx('legacy', null, -10, 'legacy_general', '舊紀錄', { origin: 'migration', op_id: null, occurred_at: earlier, effective_at: earlier, voided: true }),
  tx('buy', 2, -40, 'shop_purchase', '購買：' + wallet, { earned_delta: 0, occurred_at: earlier, effective_at: earlier }),
  tx('use', 3, 0, 'item_use', '使用道具：' + wallet, { occurred_at: earlier, effective_at: earlier }),
  tx('direct', 4, -20, 'rule_auto', '數學習作缺交'),
  tx('indirect', 5, -15, 'rule_auto', '社會習作缺交'),
  tx('unmatched', 6, -10, 'rule_auto', '測試缺操作扣分'),
  tx('hidden', 7, -15, 'rule_auto', '測試歷史扣分'),
  tx('manual', 8, 20, 'adjust', '測試加分'),
  tx('change', 9, -6, 'correction', '測試更正原因', { root_transaction_id: 'manual' }),
  tx('buy-unmatched', 10, -50, 'shop_purchase', '測試缺原操作購買', { earned_delta: 0 }),
]
function op(id, class_seq, type, payload) {
  return { op_id: 'op-' + id, class_seq, type, payload, actor_kind: 'teacher', committed_at: NOW, client_time: NOW }
}
export const operations = [
  op('buy', 2, 'shop.purchase', { ...account, item_id: 'sky-a', product_id: 'sky' }),
  op('use', 3, 'inventory.use', { item_id: 'sky-a' }),
  op('direct', 4, 'submission.set_status', { ...account, status: 'missing', task_id: 'math' }),
  op('indirect', 5, 'confirmation.confirm', { confirmation_id: 'proposal' }),
  op('hidden', 7, 'submission.set_status', { ...account, status: 'missing', task_id: 'history-done' }),
  op('manual', 8, 'points.adjust', { ...account, amount: 20 }),
  op('change', 9, 'tx.correct', { transaction_id: 'manual', expect_effective_amount: 20, new_amount: 14 }),
]
export const seed = { rows, operations, transactions, seq: 10 }

export async function loadPassbook(page, patch = {}) {
  await page.evaluate(args => window.__pptTest.passport.load(args), { ...seed, ...patch })
}

export function captureRequest(context, origin, warningsFor = () => []) {
  const all = [...DEMO_ROWS, ...rows]
  const id = row => JSON.stringify([row.entity, row.key])
  const state = new Map(all.map(row => [id(row), row]))
  const ledger = [...transactions]
  const stream = [...operations]
  const receipts = new Map()
  const submitted = []
  const cancelled = []
  let seq = 10
  let decision
  let transportUnavailable
  let hold
  let release
  let nextCreate
  function change(entry, op) {
    const current = state.get(id(entry))
    const prev_rev = current?.rev ?? 0
    const next = { ...entry, rev: prev_rev + 1, value: { ...current?.value, ...entry.value } }
    state.set(id(entry), next)
    return { ...entry, rev: next.rev, prev_rev, last_op_id: op.op_id }
  }
  function read() {
    return { server_time: NOW, class_id: DEMO_SCOPE.classId, class_seq: seq,
      rows: [...state.values()], legacy_effects: [], payroll: [], agent_batches: [] }
  }
  function rejection(op, code, current) {
    return { op_id: op.op_id, code, status: 'rejected', class_seq: null, committed_at: null,
      replayed: false, warnings: [], changes: [], result: standardResult, current }
  }
  function apply(original) {
    if (receipts.has(original.op_id)) return { ...receipts.get(original.op_id), replayed: true }
    const rejected = decision?.(original)
    if (rejected) return rejection(original, rejected.code, rejected.current)
    const { op_id, type, payload } = original
    const changes = []
    let amount = payload.amount
    let kind = 'adjust'
    let reason = payload.reason ?? '手動調整'
    let root
    if (type === 'points.apply_rule') {
      const rule = state.get(id({ entity: 'rule', key: { rule_id: payload.rule_id } }))
      amount = rule.value.amount
      reason = rule.value.name
    } else if (type === 'tx.correct' || type === 'tx.reverse') {
      root = ledger.find(row => row.transaction_id === payload.transaction_id)
      amount = (payload.new_amount ?? 0) - payload.expect_effective_amount
      kind = type === 'tx.correct' ? 'correction' : 'reversal'
    } else if (type === 'op.undo') {
      const use = payload.target_op_id === 'op-use'
      root = ledger.find(row => row.op_id === payload.target_op_id)
      amount = root.amount === 0 ? 0 : -root.amount
      kind = 'reversal'
      changes.push(change(row('inventory_item', { item_id: 'sky-a' }, { status: use ? 'held' : 'returned' }), original))
    }
    const balance = state.get(id(bank(0))).value.balance + amount
    changes.push(change(row('account', account, { balance }), original))
    const entry = tx('entry-' + ++seq, seq, amount, kind, reason, { op_id, root_transaction_id: root?.transaction_id ?? null })
    ledger.push(entry)
    stream.push({ ...op('entry-' + seq, seq, type, payload), op_id })
    const result = { ...standardResult, transactions: [entry.transaction_id] }
    const receipt = { op_id, status: 'committed', code: 'OK', result, replayed: false,
      warnings: warningsFor(original), changes, class_seq: seq, committed_at: NOW }
    receipts.set(op_id, receipt)
    return receipt
  }
  return context.route(origin + '/api/v2/**', async route => {
    const name = new URL(route.request().url()).pathname
    const input = route.request().postDataJSON()
    const reply = body => route.fulfill({ json: body })
    if (name === '/api/v2/read/classes') return reply({ server_time: NOW, classes: [
      { class_id: DEMO_SCOPE.classId, class_seq: seq, rev: DEMO_ROWS[0].rev, value: DEMO_ROWS[0].value, last_export_at: null },
    ] })
    if (name === '/api/v2/read/state') return reply({ ...read(),
      transactions: { items: ledger, next: null }, operations: { items: stream, next: null },
    })
    if (name === '/api/v2/read/changes') return reply({ ...read(), full: false, since_seq: input.since_seq,
      transactions: ledger.filter(tx => tx.class_seq > input.since_seq), operations: stream.filter(op => op.class_seq > input.since_seq),
    })
    if (name === '/api/v2/ops/cancel') {
      cancelled.push(input.op_id)
      return reply({ server_time: NOW, receipt: { ...rejection({ op_id: input.op_id }, 'OK'), status: 'cancelled' } })
    }
    if (name !== '/api/v2/ops') return route.abort()
    submitted.push(...input.ops)
    nextCreate?.()
    await hold
    if (transportUnavailable) return route.abort()
    const batch = input.ops.map(apply)
    return reply({ server_time: NOW, class_seq: seq, receipts: batch })
  }).then(() => ({
    submitted, cancelled,
    replaceRule(rule) { state.set(id(rule), rule); seq++ },
    reject(callback) { decision = callback },
    unavailable(value) { transportUnavailable = value },
    hold() {
      hold = new Promise(resolve => { release = resolve })
      return new Promise(resolve => { nextCreate = resolve })
    },
    release() { release?.(); hold = undefined; nextCreate = undefined },
  }))
}
