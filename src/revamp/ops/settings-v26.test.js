import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { createOperation, createOperationBatch, projectors } from './index.js'
import { listOperations, openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'
import { projectRows } from '../data/predicted-data.js'

const scope = { accountId: '測試帳號', classId: '測試班' }
const options = { randomUUID, now: Date.now }
const product = { name: '鉛筆', icon: '✏️', price: 30, price_unit: 'point', stock: 0, initial_stock: 0 }
const rule = { name: '認真發言', amount: 0, kind: 'manual', category: '上課' }
const limits = {
  max_students_per_call: 5, max_students_per_10min: 10, max_points_per_tx: 200,
  max_points_per_student_per_day: 300, max_pending_held: 5,
}

async function withQueue(work) {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await work(db)
  } finally {
    db.close()
  }
}

test.each([
  ['ruleCategories', [{ id: '舊類別', name: '上課', icon: '📚', extra: true }]],
  ['shopMeta', { name: '商店', icon: '🐱', extra: true }],
  ['currency', { base: { name: '積分' }, tier1: { rate: 77 }, tier2: { rate: 1000 } }],
  ['agentLimits', limits], ['correctionOverdueGraceDays', 0], ['currentSemester', null],
])('%s 入列保留值，以獨立鍵預估', (key, value) => withQueue(async db => {
  const result = await createOperation(db, scope, 'setting.set', { key, value }, options)
  expect(result).toMatchObject({ kind: 'created', operation: { expect: { rev: 0 }, payload: { key, value } } })
  expect(projectors['setting.set'](result.operation)).toEqual([{ entity: 'setting', key: { key }, value: { value } }])
}))

test.each([
  ['ruleCategories', ['上課']], ['shopMeta', []], ['currency', { base: {}, tier1: { rate: 0 }, tier2: { rate: 1 } }],
  ['agentLimits', { ...limits, max_pending_held: 0 }], ['correctionOverdueGraceDays', 366], ['currentSemester', '114-3'],
])('%s 的無效值不入列', (key, value) => withQueue(async db => {
  expect(await createOperation(db, scope, 'setting.set', { key, value }, options))
    .toMatchObject({ kind: 'invalid_input', field: 'value' })
  expect(await listOperations(db, scope)).toEqual([])
}))

test.each([
  ['product', 'product_id', product], ['rule', 'rule_id', rule],
])('%s 建立、停用、重新啟用連鎖並只預估該列', (entity, field, input) => withQueue(async db => {
  const id = randomUUID()
  const result = await createOperationBatch(db, scope, [
    { type: entity + '.save', input: { ...input, [field]: id } },
    { type: entity + '.retire', input: { [field]: id } },
    { type: entity + '.save', input: { ...input, [field]: id, name: '改名' } },
  ], options)
  expect(result.kind).toBe('created')
  const [created, retired, restored] = result.operations
  expect(created).toMatchObject({ expect: { rev: 0 }, payload: { [field]: id } })
  expect(retired).toMatchObject({ expect: { after_op: created.op_id }, payload: { [field]: id } })
  expect(restored).toMatchObject({ expect: { after_op: retired.op_id }, payload: { [field]: id } })
  for (const [index, disabled, name] of [[2, true, input.name], [3, false, '改名']]) {
    expect(projectRows([], result.operations.slice(0, index), projectors).rows)
      .toMatchObject([{ entity, key: { [field]: id }, value: { disabled, name } }])
  }
}))

test.each([
  ['product.save', { ...product, stock: null }, 'stock'],
  ['product.save', { ...product, price: 0.5 }, 'price'],
  ['product.save', { ...product, price_unit: 'other' }, 'price_unit'],
  ['rule.save', { ...rule, event: 'submission.late' }, 'event'],
  ['rule.save', { ...rule, kind: 'event', event: 'unknown' }, 'event'],
  ['rule.save', { ...rule, amount: 100001 }, 'amount'],
])('%s 拒絕不符契約的 %j', (type, input, field) => withQueue(async db => {
  expect(await createOperation(db, scope, type, input, options)).toMatchObject({ kind: 'invalid_input', field })
  expect(await listOperations(db, scope)).toEqual([])
}))
