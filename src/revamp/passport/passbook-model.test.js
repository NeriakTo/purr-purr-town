import { describe, expect, it } from 'vitest'
import { amountInput, passbookModel, passbookOutcome, passbookPeriod, undoUseTarget } from './passbook-model.js'
import { passbookConflictPaths } from './passbook-conflicts.js'

const student_id = 'person-a'
function tx(transaction_id, amount, kind, class_seq, extra = {}) {
  const effective_at = class_seq < 5 ? '2026-10-31T16:00:00Z' : '2026-11-15T16:00:00Z'
  return { transaction_id, student_id, amount, earned_delta: amount, kind, effective_at,
    occurred_at: effective_at, class_seq, op_id: transaction_id, ...extra }
}
const rows = [
  { entity: 'setting', key: { key: 'semesterPeriods' }, value: { value: {
    midterm: { start: '2026-11-01', end: '2026-11-01' },
    final: { start: '2026-11-16', end: '2026-11-30' },
  } } },
  { entity: 'confirmation', key: { confirmation_id: 'confirm' }, value: { student_id, task_id: 'task-b' } },
]
const model = { current: [{ id: 'task-a' }], history: [{ id: 'task-b' }], used: [] }
const groupOf = (book, id) => book.groups.find(({ root }) => root.transaction_id === id)

function book({ transactions = [], balance = 0, confirmed = rows, operations = [], queue = [], state = {}, readSequence } = {}) {
  return passbookModel({ confirmed, transactions, operations, queue, state, readSequence }, student_id, { ...model, balance })
}

describe('村民護照存摺', () => {
  it('先回推逐筆結餘，再分期及重排根交易，跨期更正退回還算在原有效日', () => {
    const transactions = [
      tx('opening', 100, 'migration_opening_adjustment', 0, { effective_at: null, earned_delta: 0 }),
      tx('original', 10, 'adjust', 2),
      tx('later', -3, 'adjust', 5),
      tx('corrected', -4, 'correction', 6, { root_transaction_id: 'original' }),
      tx('second-correction', 0, 'correction', 7, { root_transaction_id: 'original' }),
      tx('returned', -6, 'reversal', 8, { root_transaction_id: 'original' }),
    ].reverse()
    const result = book({ transactions, balance: 97 })
    expect([...result.balances]).toEqual([['returned', 97], ['second-correction', 103], ['corrected', 103], ['later', 107], ['original', 110], ['opening', 100]])
    expect(groupOf(result, 'original')).toMatchObject({ correct: false, reverse: false, reversed: true })
    expect(groupOf(result, 'opening')).toMatchObject({ correct: false, reverse: false })
    expect(passbookPeriod(result, 'midterm')).toMatchObject({ count: 4, net: 0 })
    expect(passbookPeriod(result, 'final')).toMatchObject({ count: 1, net: -3 })
    expect(passbookConflictPaths({ rootId: 'original', card: 'tx-reversed' }, result, model)).toEqual({
      'record-adjustment': { reason: undefined },
    })
  })

  it('無根子列與舊作廢保留為可讀列，流水缺筆或尚在分頁不補造結餘', () => {
    const transactions = [
      tx('legacy', 0.3, 'legacy_general', 1, { voided: true }),
      tx('orphan', -0.1, 'correction', 2, { root_transaction_id: 'missing' }),
    ]
    const reconciled = book({ transactions, balance: 0.2 })
    expect([...reconciled.balances.values()]).toEqual([0.2, 0.3])
    expect(groupOf(reconciled, 'legacy').correct).toBe(false)
    expect(groupOf(reconciled, 'orphan').reverse).toBe(false)
    expect(book({ transactions, balance: 17 }).balances).toBeNull()
    expect(book({ transactions, balance: 0.2, state: { readSyncedSeq: 1 }, readSequence: 2 }).balances).toBeNull()
  })

  it('只定位同學生、兩種成立來源且任務清單可到達的負數扣分', () => {
    const operations = [
      { op_id: 'direct', type: 'submission.set_status', payload: { student_id, task_id: 'task-a' } },
      { op_id: 'indirect', type: 'confirmation.confirm', payload: { confirmation_id: 'confirm' } },
      { op_id: 'not-reachable', type: 'submission.set_status', payload: { student_id, task_id: 'hidden' } },
      { op_id: 'other-student', type: 'submission.set_status', payload: { student_id: 'person-b', task_id: 'task-a' } },
    ]
    const transactions = [...operations.map(({ op_id }, index) => tx(op_id, -10, 'rule_auto', index + 1)),
      tx('missing', -10, 'rule_auto', 5), tx('positive', 10, 'rule_auto', 6, { op_id: 'direct' })]
    const result = book({ transactions, operations })
    expect(groupOf(result, 'direct').taskId).toBe('task-a')
    expect(groupOf(result, 'indirect').taskId).toBe('task-b')
    for (const id of ['not-reachable', 'other-student', 'missing', 'positive']) expect(groupOf(result, id).taskId).toBeNull()
  })

  it('同名道具採原操作和道具鍵核對，退貨只對目前持有且未退回的購買', () => {
    const item = { entity: 'inventory_item', key: { item_id: 'item-a' }, value: {
      student_id, product_id: 'product-a', purchase_transaction_id: 'purchase', product_name: '測試道具', status: 'held',
    } }
    const sameName = { ...item, key: { item_id: 'item-b' }, value: { ...item.value, purchase_transaction_id: 'unknown', status: 'used' } }
    const purchase = { op_id: 'purchase', type: 'shop.purchase', payload: { student_id, item_id: 'item-a', product_id: 'product-a' } }
    const use = { op_id: 'use', type: 'inventory.use', payload: { item_id: 'item-a' }, class_seq: 2 }
    const options = { operations: [purchase, use], transactions: [tx('purchase', -10, 'shop_purchase', 1, { origin: 'op' })] }
    const held = book({ ...options, confirmed: [item, sameName] })
    expect(groupOf(held, 'purchase').returnTarget).toBe(purchase)
    expect(groupOf(held, 'purchase').reverse).toBe(false)
    expect(undoUseTarget(sameName, held)).toBeNull()
    const used = { ...item, value: { ...item.value, status: 'used' } }
    const withUse = book({ ...options, confirmed: [used, sameName] })
    expect(undoUseTarget(used, withUse)).toBe(use)
    expect(groupOf(withUse, 'purchase').returnTarget).toBeNull()
    expect(passbookConflictPaths({ card: 'item-changed', rootId: 'purchase' }, withUse, { used: [used, sameName] })).toEqual({
      'undo-use': 'item-a', 'manual-add-back': { amount: '10', reason: undefined },
    })
  })

  it('手動和更正只收限界內整數，零只用於更正', () => {
    for (const text of ['', '1.5', '3e2', '0x10', '100001', '-100001', '0']) expect(amountInput(text)).toBeNull()
    expect(amountInput('0', true)).toBe(0)
    expect(amountInput('-100000')).toBe(-100000)
    expect(amountInput('+100000')).toBe(100000)
  })

  it('只採同帳號、同班、同筆的成立通知，切班後同編號仍不能結清', () => {
    const scope = { accountId: 'local-a', classId: 'room-a' }
    const event = { ...scope, op_id: 'operation-a', outcome: 'committed' }
    const target = { scope, id: event.op_id }
    expect(passbookOutcome({ ...target, event })).toBe('已存好')
    expect(passbookOutcome({ ...target, event: { ...event, accountId: 'local-b' } })).toBe('待送')
    expect(passbookOutcome({ ...target, event: { ...event, classId: 'room-b' } })).toBe('待送')
    expect(passbookOutcome({ ...target, event: { ...event, op_id: 'operation-b' } })).toBe('待送')
  })
})
