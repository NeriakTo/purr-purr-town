import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { createOperations, listOperations, openQueueDatabase, runStorageTransaction, saveLocalLogin } from '../storage/queue-storage.js'
import { readSettings, settingsSnapshot } from './settings-data.js'
import { changeDraft, draftOperations, writeSettings } from './settings-write.js'

const scope = { accountId: '測試教師', classId: '測試班' }
const setting = (key, value, rev = 1) => ({ entity: 'setting', key: { key }, rev, value: { value } })
const product = { name: '鉛筆', icon: null, price: 0.5, price_unit: 'point', stock: null, initial_stock: 10, description: null, disabled: false }
const productRow = { entity: 'product', key: { product_id: '舊編號' }, rev: 2, value: product }
const ruleRow = {
  entity: 'rule', key: { rule_id: '舊規則' }, rev: 3,
  value: { kind: 'manual', event: null, name: '認真發言', category: '上課', amount: 0, icon: null, disabled: false },
}
const productKey = 'product:舊編號'
const ruleKey = 'rule:舊規則'
const change = (snapshot, key, modify, draft = new Map()) => changeDraft(draft, key, snapshot.byAddress.get(key), modify)
const apply = (db, rows) => runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite',
  tx => applyReadRowsInTransaction(tx, scope, rows))

test('讀取舊商品與零額規則，保留原欄及各自版本', () => {
  const { byAddress } = settingsSnapshot([productRow, ruleRow, setting('currentSemester', null, 4)])
  expect(byAddress.get(productKey)).toMatchObject({ expect: { rev: 2 }, value: product })
  expect(byAddress.get(ruleKey)).toMatchObject({ expect: { rev: 3 }, value: ruleRow.value })
  expect(byAddress.get('currentSemester')).toMatchObject({ expect: { rev: 4 }, value: null })
})

test('類別刪除只列設定鍵，明確改分類才另列原規則且保留零額', () => {
  const snapshot = settingsSnapshot([ruleRow, setting('ruleCategories', [{ id: '原類別', name: '上課' }])])
  expect(snapshot.byAddress.has(ruleKey)).toBe(true)
  const draft = change(snapshot, 'ruleCategories', () => [])
  expect(draftOperations(draft, scope.classId).items).toEqual([
    { type: 'setting.set', input: { key: 'ruleCategories', value: [] } },
  ])
  const items = draftOperations(change(snapshot, ruleKey, row => ({ ...row, category: '' }), draft), scope.classId).items
  expect(items[1]).toMatchObject({ type: 'rule.save', input: { rule_id: '舊規則', amount: 0, category: '' } })
})

test('舊商品可直接停用，改存要求修正，修成零庫存後初始值保持', () => {
  const snap = settingsSnapshot([productRow])
  expect(snap.byAddress.has(productKey)).toBe(true)
  const plan = patch => draftOperations(change(snap, productKey, row => ({ ...row, ...patch })), scope.classId)
  expect(plan({ name: '新名' }).problem).toBeTruthy()
  expect(plan({ disabled: true }).items).toEqual([{ type: 'product.retire', input: { product_id: '舊編號' } }])
  expect(plan({ price: '0', stock: '0' }).items).toMatchObject([{
    type: 'product.save', input: { product_id: '舊編號', price: 0, stock: 0, initial_stock: 10 },
  }])
})

test('同列已改時整批不入列，未衝突的新設定可依原基準再送', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await apply(db, [ruleRow, setting('currentSemester', '115-1')])
    const snapshot = (await readSettings(db, scope)).predicted
    expect(snapshot.byAddress.has(ruleKey)).toBe(true)
    const semesterDraft = change(snapshot, 'currentSemester', () => null)
    const draft = change(snapshot, ruleKey, row => ({ ...row, amount: '17' }), semesterDraft)
    await apply(db, [{ ...ruleRow, rev: 4, value: { ...ruleRow.value, amount: 13 } }])
    expect(await writeSettings(db, scope, draftOperations(draft, scope.classId), () => true)).toMatchObject({ code: 'SETTINGS_STALE' })
    expect(await listOperations(db, scope)).toEqual([])
    expect(await writeSettings(db, scope, draftOperations(semesterDraft, scope.classId), () => true)).toMatchObject({
      kind: 'created', operations: [{ expect: { rev: 1 }, payload: { key: 'currentSemester', value: null } }],
    })
  } finally {
    db.close()
  }
})

test.each(['shop.purchase', 'op.undo'])('%s 在途會攔下同商品庫存寫入，保留交易原操作', async type => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await apply(db, [productRow])
    const { predicted } = await readSettings(db, scope)
    expect(predicted.byAddress.has(productKey)).toBe(true)
    const draft = change(predicted, productKey, row => ({ ...row, stock: 4, price: 2 }))
    const productTarget = { entity: 'product', key: { product_id: '舊編號' } }
    const payload = type === 'shop.purchase' ? { product_id: '舊編號' } : { target_op_id: '原購買' }
    const [pending] = await createOperations(db, scope, [{ type, payload, targets: [productTarget] }], {
      randomUUID: () => crypto.randomUUID(), now: Date.now,
    })
    expect(await writeSettings(db, scope, draftOperations(draft, scope.classId), () => true))
      .toMatchObject({ code: 'SETTINGS_STOCK_PENDING' })
    expect((await listOperations(db, scope)).map(op => op.op_id)).toEqual([pending.op_id])
  } finally {
    db.close()
  }
})

test('尚未補齊的規則禁止編輯，其他設定維持可寫', () => {
  const snapshot = settingsSnapshot([{ ...ruleRow, incomplete: true }, setting('shopMeta', { name: '商店' })])
  expect(snapshot.byAddress.get(ruleKey)).toMatchObject({ incomplete: true })
  const draft = change(snapshot, ruleKey, row => ({ ...row, amount: 10 }))
  expect(draft.size).toBe(0)
  const next = change(snapshot, 'shopMeta', () => ({ name: '新商店' }), draft)
  expect(draftOperations(next, scope.classId).items).toEqual([
    { type: 'setting.set', input: { key: 'shopMeta', value: { name: '新商店' } } },
  ])
})
