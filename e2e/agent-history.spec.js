import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { createPinVerifier } from '../src/revamp/pin/pin-data.js'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { pinPrompt, typeTestPin } from './pin-fixture.js'
import { undersizedControls } from './appearance-hit-area.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const { apiOrigin } = readE2eSettings(process.env)
const instant = '2026-12-05T16:50:00Z'
const taskId = '合成作業'
const pointType = 'points.adjust'
const markType = 'submission.set_status'
const student = seat => ({ id: studentIdOf(seat), seat, name: '測試' + String(seat).padStart(2, '0') })
const mark = (seat, fields = {}) => ({
  op_id: '點收' + seat, type: markType, student: student(seat), task_id: taskId, task_title: '測試閱讀紀錄',
  status: 'on_time', current_status: 'on_time', basis_rev: 2, changes: [
    { entity: 'submission', key: { task_id: taskId, student_id: studentIdOf(seat) }, prev_rev: 1, rev: 2 },
  ], is_new: true, committed: true, result: 'committed', can_undo: true, point_changes: [], ...fields,
})
const points = (seat, fields = {}) => ({
  op_id: '加分' + seat, type: pointType, student: student(seat), amount: 5, changes: [],
  is_new: true, committed: true, result: 'committed', can_undo: true, point_changes: [],
  transaction_id: '合成交易' + seat, ...fields,
})
const batch = (id, members, effective_at, fields = {}) => ({
  batch_id: id, created_at: effective_at, effective_at, op_count: members.filter(item => item.committed).length,
  pending_held: false, held_ops: null, undone: false, members, ...fields,
})
const today = batch('今天', [mark(1), points(2), points(3)], '2026-12-05T16:42:00Z', {
  created_at: '2026-12-05T15:42:00Z', op_count: 4,
})
const partial = batch('部分', [mark(4), marksChanged(), points(6), points(7, {
  result: 'previously_undone', can_undo: false,
}), points(8, { committed: false, result: 'not_committed', can_undo: false })], '2026-12-05T16:18:00Z')
const settled = batch('已撤銷', [points(9, { result: 'undone', can_undo: false })], '2026-12-05T16:12:00Z', { undone: true })
const correctable = batch('只可更正', [points(10, { result: 'correctable', can_undo: false })], '2026-12-05T16:10:00Z')
const yesterday = batch('昨天', [mark(11)], '2026-12-05T15:59:59Z')
const agentReversal = batch('小野撤銷', [{
  op_id: '撤銷昨天', type: 'batch.undo', is_new: true, committed: true, can_undo: false,
  undo_targets: [
    points(2, { amount: 2 }),
    mark(11),
  ],
}], '2026-12-05T16:45:00Z')
const rejectedReversal = batch('未成立的撤銷', [{
  op_id: '撤銷未成立', type: 'op.undo', is_new: true, committed: false, can_undo: false, undo_targets: [],
}], '2026-12-05T16:46:00Z')
const ignored = batch('其他動作', [points(12, { type: 'comment.apply_generated' })], '2026-12-05T16:48:00Z')
const otherClass = batch('另一班', [mark(13)], '2026-12-05T16:49:00Z')

function marksChanged() {
  return mark(5, { current_status: 'late', basis_rev: 3, result: 'changed', can_undo: false })
}

const resolved = {
  ...partial, undone: true,
  members: partial.members.map((member, index) => {
    if (index === 0) return { ...member, result: 'undone', can_undo: false }
    if (index === 2) return { ...member, result: 'changed', can_undo: false,
      point_changes: [{ original_amount: 5, amount: 2, current_amount: 0 }] }
    return member
  }),
}

const button = (root, name) => root.getByRole('button', { name, exact: true })
const panel = page => page.getByRole('dialog', { name: '村莊歷史', exact: true })

test.use({ timezoneId: 'America/Los_Angeles', viewport: { width: 1180, height: 820 } })

const ledgerProduct = { id: '合成商品一', name: '合成書籤' }
const ledgerItem = '合成道具一'
const ledgerRows = [
  { entity: 'product', key: { product_id: ledgerProduct.id }, rev: 2, value: {
    name: ledgerProduct.name, icon: null, description: null, price: 15, price_unit: 'point',
    stock: 3, initial_stock: 3, disabled: false,
  } },
  { entity: 'inventory_item', key: { item_id: ledgerItem }, rev: 2, value: {
    student_id: studentIdOf(1), product_id: ledgerProduct.id, product_name: ledgerProduct.name, status: 'held',
  } },
]
const adjusted = points(1, { type: 'tx.correct', op_id: '合成更正一', amount: -5,
  root_transaction_id: '合成根交易', changes: [{ field: 'amount', before: 30, after: 25 }] })
const bought = points(1, { type: 'shop.purchase', op_id: '合成購買一', amount: -15,
  item_id: ledgerItem, product: ledgerProduct,
  changes: [{ entity: 'inventory_item', key: { item_id: ledgerItem }, prev_rev: 0, rev: 1 }] })
const used = { ...bought, type: 'inventory.use', op_id: '合成使用一', amount: 0 }
const saved = {
  type: 'product.save', op_id: '合成改商品', product: ledgerProduct, student: null, amount: null,
  is_new: true, committed: true, result: 'correctable', can_undo: false,
  changes: [{ field: 'description', before: '合成原說明', after: null }],
}
const created = { ...saved, op_id: '合成新增商品', changes: [
  { field: 'name', after: ledgerProduct.name }, { field: 'price', after: 15 },
  { field: 'price_unit', after: 'point' }, { field: 'stock', after: 3 },
] }
const retired = { ...saved, type: 'product.retire', op_id: '合成停用商品',
  changes: [{ field: 'disabled', before: false, after: true }] }
const clearedProduct = { ...saved, changes: [
  { field: 'icon', before: '魚', after: null },
  { field: 'description', before: '合成原說明\n合成第二行', after: '' },
  { field: 'internal_error', before: 'SCOPE_FORBIDDEN', after: 'OP-77' },
  { field: 'item_status', before: 'held', after: 'returned' },
] }
const priceEdited = { ...saved, changes: [{ field: 'price', before: 15, after: 20 }] }
const currencyEdited = { ...saved, changes: [{ field: 'price_unit', before: 'point', after: 'fish' }] }
const reopenedProduct = { ...saved, changes: [{ field: 'disabled', before: true, after: false }] }
const disabledProduct = { id: '合成停用一', name: '合成停用書籤' }
const productLocationRows = [...ledgerRows, { ...ledgerRows[0], key: { product_id: disabledProduct.id },
  value: { ...ledgerRows[0].value, name: disabledProduct.name, disabled: true } }]
const itemLocationRows = [...ledgerRows, ...Object.entries({ 合成已用: 'used', 合成退貨: 'returned' })
  .map(([item_id, status]) => ({ ...ledgerRows[1], key: { item_id }, value: { ...ledgerRows[1].value, status } }))]
const changedLedger = [
  { ...bought, op_id: '合成買後使用', item_id: '合成已用' },
  { ...adjusted, transaction_id: '合成更正子交易' },
  { ...bought, op_id: '合成買後退貨', item_id: '合成退貨' },
  { ...bought, op_id: '合成買後遺失', item_id: '合成讀不到' },
  { ...used, op_id: '合成使用後復原' },
  { ...used, op_id: '合成使用後退貨', item_id: '合成退貨' },
].map(member => ({ ...member, result: 'changed', can_undo: false }))
const historyTransactions = [
  [adjusted.root_transaction_id, adjusted.op_id, 30, 'adjust', '合成原交易'],
  ['合成更正子交易', adjusted.op_id, -5, 'correction', '合成更正', adjusted.root_transaction_id],
  [bought.transaction_id, bought.op_id, -15, 'shop_purchase', '購買合成書籤'],
].map(([transaction_id, op_id, amount, kind, reason, root_transaction_id], index) => ({
  transaction_id, op_id, amount, kind, reason, root_transaction_id, student_id: studentIdOf(1), earned_delta: 0,
  class_seq: index + 2, effective_at: instant, occurred_at: instant, origin: 'op',
}))

test('從摘要單筆撤銷更正點數、購買與使用道具', async ({ page }) => {
  const transactions = batch('交易單筆', [adjusted, bought, used], today.effective_at)
  const { root, sent } = await enter(page, { batches: [transactions], singleUndoBatch: transactions.batch_id,
    extraRows: ledgerRows })
  const card = await toggle(root, transactions.batch_id)
  for (const member of transactions.members) {
    await button(card, '撤銷這筆').first().click()
    await expect.poll(() => sent.at(-1)).toMatchObject({ type: 'op.undo', payload: { target_op_id: member.op_id } })
    await expect(card.locator('[data-agent-result="undone"]')).toHaveCount(transactions.members.indexOf(member) + 1)
  }
})

test('交易商店批次按人與商品去重，依動作順序顯示標題', async ({ page }) => {
  const when = today.effective_at
  const namedTask = { ...saved, type: 'task.create', task_id: '合成作業一' }
  const due = { ...adjusted, type: 'correction.set_due' }
  const { root } = await enter(page, { extraRows: ledgerRows, batches: [
    batch('單一更正', [adjusted], when),
    batch('商品操作', [saved, created, { ...saved, op_id: '合成再次修改' }], when),
    batch('同人購買', [bought, { ...bought, op_id: '合成購買二', item_id: '合成道具二' }], when),
    batch('全部未成立', [{ ...adjusted, committed: false, result: 'not_committed', can_undo: false }], when),
    batch('全部類別', [retired, used, due, bought, saved, adjusted, namedTask, points(2), mark(1), created], when),
    batch('小野撤銷購買', [{ ...agentReversal.members[0], undo_targets: [
      { op_id: bought.op_id, type: bought.type, student: bought.student, status: null, amount: bought.amount },
    ] }], when),
  ] })
  const titles = {
    單一更正: '更正點數 1 人', 商品操作: '新增商品 1 項、改商品 1 項', 同人購買: '購買商品 1 人',
    全部未成立: '沒有記錄成立', 小野撤銷購買: '撤銷購買商品 1 人',
    全部類別: '點收 1 人、加分 1 人、新增作業 1 份、改訂正期限 1 人、更正點數 1 人、購買商品 1 人、使用道具 1 人、新增商品 1 項、改商品 1 項、停用商品 1 項',
  }
  for (const [id, title] of Object.entries(titles)) {
    await expect(group(root, id).getByText(title, { exact: true })).toBeVisible()
  }
  const reversed = await toggle(root, '小野撤銷購買')
  await expect(reversed.getByRole('cell', { name: '購買商品', exact: true })).toBeVisible()
  await expect(reversed.getByText('扣 15 分')).toHaveCount(0)
})

test('逐筆顯示交易對象與幣名，整批撤銷後保留商品更正', async ({ page }) => {
  const when = today.effective_at
  const { root, sent } = await enter(page, { extraRows: ledgerRows, batches: [
    batch('交易商品混合', [adjusted, bought, used, saved], when), batch('只含商品', [created, retired], when),
    batch('同額與空額更正', [
      { ...adjusted, op_id: '合成同額', changes: [{ field: 'amount', before: 30, after: 30 }] },
      { ...adjusted, op_id: '合成空額', changes: [] },
    ], when),
  ] })
  const only = await toggle(root, '只含商品')
  await expect(button(only, '撤銷這批')).toHaveCount(0)
  await expect(button(only, '撤銷這筆')).toHaveCount(0)
  const same = await toggle(root, '同額與空額更正')
  await expect(same.getByText('+30 積分', { exact: true })).toBeVisible()
  await expect(same.getByRole('cell', { name: '更正點數', exact: true })).toHaveCount(1)
  const mixed = await toggle(root, '交易商品混合')
  await expect(mixed.getByText('+30 → +25 積分', { exact: true })).toBeVisible()
  await expect(mixed.getByText('合成書籤 · -15 積分', { exact: true })).toBeVisible()
  await expect(mixed.getByRole('cell', { name: '使用道具 合成書籤', exact: true })).toBeVisible()
  const product = mixed.getByRole('row').filter({ hasText: '改商品' })
  await expect(product.getByText('可更正', { exact: true })).toBeVisible()
  await expect(button(product, '前往更正：合成書籤')).toBeVisible()
  await expect(button(product, '撤銷這筆')).toHaveCount(0)
  await button(mixed, '撤銷這批').click()
  await expect.poll(() => sent.at(-1)).toMatchObject({ type: 'batch.undo', payload: { batch_id: '交易商品混合' } })
  await expect(mixed.getByRole('row').filter({ hasText: '購買商品' }).getByText('已撤銷', { exact: true })).toBeVisible()
  await expect(product.getByText('可更正', { exact: true })).toBeVisible()
  await expect(button(product, '前往更正：合成書籤')).toBeVisible()
})

test('商品前後值只列有變的欄位，合併價格幣別並保留完整描述', async ({ page }) => {
  const { root } = await enter(page, { extraRows: ledgerRows, batches: Object.entries({
    清空欄位: clearedProduct, 改價格: priceEdited, 改幣別: currencyEdited, 停用商品: retired, 重新上架: reopenedProduct,
    新增商品: created, 同值重存: { ...saved, changes: Object.entries(ledgerRows[0].value)
      .map(([field, value]) => ({ field, before: value, after: value })) },
    缺少商品: { ...priceEdited, product: { id: '合成遺失商品', name: '合成遺失商品' } },
    清空庫存: { ...saved, changes: [{ field: 'stock', before: 3, after: null },
      { field: 'initial_stock', before: 5, after: 3 }] },
  }).map(([id, member]) => batch(id, [member], today.effective_at)) })
  await expect(root.getByRole('table', { name: '前後值' })).toHaveCount(0)
  const expected = {
    清空欄位: [['圖示', '魚', '（空白）'], ['描述', '合成原說明\n合成第二行', '（空白）']],
    改價格: [['價格', '15 積分', '20 積分']], 改幣別: [['價格', '15 積分', '15 小魚乾']],
    停用商品: [['狀態', '使用中', '已停用']], 重新上架: [['狀態', '已停用', '使用中']],
    新增商品: [['商品', '尚未建立', '合成書籤 · 15 積分 · 庫存 3']], 同值重存: [], 缺少商品: [['價格', '15', '20']],
    清空庫存: [['庫存', '3', '未設定'], ['初始庫存', '5', '3']],
  }
  for (const [id, rows] of Object.entries(expected)) {
    const card = await toggle(root, id)
    const table = card.getByRole('table', { name: '前後值' })
    if (rows.length) {
      await expect(table.getByRole('columnheader')).toHaveText(['修改前', '修改後'])
      await expect(table.getByRole('rowheader')).toHaveText(rows.map(row => row[0]))
      for (const [label, before, after] of rows) {
        const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: label, exact: true }) })
        await expect(row.getByRole('cell')).toHaveText([before, after])
      }
      if (id === '清空欄位') {
        await expect(table.getByText('合成原說明 合成第二行')).toHaveCSS('white-space', 'pre-wrap')
      }
    } else {
      await expect(table).toHaveCount(0)
    }
    await expect(card).not.toContainText(/\b(?:point|fish|cookie|held|used|returned|internal_error|SCOPE_FORBIDDEN|OP-77)\b/)
  }
})

const shopSettings = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
const productDestination = dialog => dialog.locator('[data-product-destination="true"]')
const originalProduct = dialog => dialog.getByText(/^小野修改前：/)
const trailDate = '2026-12-05T15:50:00Z'

test('地圖摘要定位商店商品，存檔後保留摘要日期、展開、捲動與焦點', async ({ page }) => {
  const older = Array.from({ length: 16 }, (_, index) => batch('合成較早' + index, [adjusted], '2026-12-05T15:55:00Z'))
  const { root, sent } = await enter(page, { section: 'map', extraRows: productLocationRows, batches: [
    ...older, batch('昨天改商品', [{ ...clearedProduct, changes: [...clearedProduct.changes, ...priceEdited.changes] }], trailDate),
    batch('昨天停用商品', [{ ...retired, product: disabledProduct }], trailDate), batch('昨天新增商品', [created], trailDate),
  ] })
  await dateMenu(root).selectOption('2026-12-05')
  const card = await toggle(root, '昨天改商品')
  const opener = button(card, '前往更正：合成書籤')
  const scroll = () => root.locator('.ppt-agent-history').evaluate(node => node.scrollTop)
  await opener.scrollIntoViewIfNeeded()
  const savedScroll = await scroll()
  expect(savedScroll).toBeGreaterThan(0)
  await opener.click()
  const settings = shopSettings(page)
  await expect(settings.getByRole('tab', { name: '商店設定' })).toHaveAttribute('aria-selected', 'true')
  const product = productDestination(settings)
  await expect(product).toHaveAttribute('data-product-id', ledgerProduct.id)
  const name = product.getByLabel('商品名稱')
  await expect(name).toBeFocused()
  await expect(originalProduct(product)).toHaveText('小野修改前：圖示 魚、價格 15 積分、描述 合成原說明 合成第二行')
  await expect(product.getByLabel('描述（選填）')).toHaveValue('')
  await name.fill('合成修正書籤')
  await product.getByLabel('描述（選填）').fill('合成原說明')
  await button(settings, '儲存設定').click()
  await expect.poll(() => sent.at(-1)).toMatchObject({ type: 'product.save', payload: {
    product_id: ledgerProduct.id, name: '合成修正書籤', description: '合成原說明',
  } })
  await returnToSummary(settings).click()
  await expect(opener).toBeFocused()
  await expect(dateMenu(root)).toHaveValue('2026-12-05')
  await expect(card.getByRole('table', { name: '逐筆明細' })).toBeVisible()
  expect(await scroll()).toBe(savedScroll)
  await opener.click()
  await expect(name).toHaveValue('合成修正書籤')
  await returnToSummary(settings).click()
  const retiredCard = await toggle(root, '昨天停用商品')
  await button(retiredCard, '前往更正：合成停用書籤').click()
  await expect(button(product, '重新啟用')).toBeFocused()
  await expect(originalProduct(settings)).toHaveCount(0)
  await returnToSummary(settings).click()
  await button(await toggle(root, '昨天新增商品'), '前往更正：合成書籤').click()
  await expect(name).toBeFocused()
  await expect(originalProduct(settings)).toHaveCount(0)
  await returnToSummary(settings).click()
  await button(root, '關閉').click()
  await page.locator('[data-ppt-function="settings"]:visible').click()
  await expect(settings.getByRole('tab', { name: '一般設定' })).toHaveAttribute('aria-selected', 'true')
  await expect(returnToSummary(settings)).toHaveCount(0)
  await settings.getByRole('tab', { name: '商店設定' }).click()
  await expect(originalProduct(settings)).toHaveCount(0)
})

test('商品更正經過 PIN，取消回原按鈕並能以正確 PIN 定位商品', async ({ page }) => {
  const verifier = await createPinVerifier('2468')
  const { root } = await enter(page, { extraRows: ledgerRows, batches: [batch('上鎖商品', [saved], today.effective_at)],
    pin: { status: 'set', ...verifier },
  })
  const opener = button(await toggle(root, '上鎖商品'), '前往更正：合成書籤')
  await opener.click()
  await expect(pinPrompt(page)).toBeVisible()
  await expect(shopSettings(page)).toHaveCount(0)
  await button(pinPrompt(page), '取消').click()
  await expect(opener).toBeFocused()
  await opener.click()
  await typeTestPin(page)
  await expect(productDestination(shopSettings(page)).getByLabel('商品名稱')).toBeFocused()
})

test('找不到商品時在摘要顯示提示', async ({ page }) => {
  const { root } = await enter(page, { extraRows: ledgerRows, batches: [
    batch('商品遺失', [{ ...saved, product: { id: '合成不存在', name: '合成不存在' } }], today.effective_at),
  ] })
  await button(await toggle(root, '商品遺失'), '前往更正：合成不存在').click()
  await expect(root.getByRole('alert')).toHaveText('暫時找不到這個商品。')
  await expect(shopSettings(page)).toHaveCount(0)
})

test('查看交易與道具現況定位原列，只有購買後已使用免列需處理', async ({ page }) => {
  const { root } = await enter(page, { extraRows: itemLocationRows, transactions: historyTransactions, batches: [
    batch('變更交易商店', changedLedger, trailDate),
  ] })
  await dateMenu(root).selectOption('2026-12-05')
  const card = await toggle(root, '變更交易商店')
  const rows = card.locator('tbody > tr[data-agent-result="changed"]')
  await expect(card.getByText('5 筆需處理', { exact: true })).toBeVisible()
  await expect(rows.first()).toContainText('更正點數')
  await expect(rows.last()).toContainText('購買商品')
  await expect(rows.last()).toContainText('後來被改過目前已使用')
  await expect(rows.nth(1)).toContainText('目前已退貨')
  await expect(rows.nth(2)).toHaveText(/後來被改過查看現況$/)
  await expect(rows.nth(3)).toContainText('目前在背包')
  const passport = correctionPassport(page)
  const targets = [
    passport.locator('[data-transaction-id="' + adjusted.root_transaction_id + '"]'),
    passport.locator('[data-transaction-id="' + bought.transaction_id + '"]'),
    passport.locator('[data-item-id="' + ledgerItem + '"]'),
    passport.getByRole('heading', { name: /^道具背包/ }),
  ]
  for (const [index, row] of [0, 1, 3, 4].entries()) {
    const opener = button(rows.nth(row), '查看現況')
    await opener.click()
    await expect(targets[index]).toBeFocused()
    await expect(originalProduct(passport)).toHaveCount(0)
    await returnToSummary(passport).click()
    await expect(opener).toBeFocused()
    await expect(dateMenu(root)).toHaveValue('2026-12-05')
    await expect(card.getByRole('table', { name: '逐筆明細' })).toBeVisible()
  }
})

async function enter(page, { batches = [partial, yesterday, today, correctable, settled, ignored], stale = false,
  effectConflict = false, concurrentBatchUndo = false, section = 'work', extraRows = [], singleUndoBatch = today.batch_id,
  transactions = [], pin } = {}) {
  let seq = Math.max(1, ...transactions.map(row => row.class_seq))
  const sent = []
  let rejectOnce = stale
  const rows = [
    ...DEMO_ROWS,
    { entity: 'task', key: { task_id: taskId }, rev: 1, value: {
      title: '測試閱讀紀錄', task_type: '作業', published_on: '2026-12-05', due_on: '2026-12-06', voided: false,
    } },
    { entity: 'submission', key: mark(1).changes[0].key, rev: 2, value: { status: 'on_time', assignment_active: true } },
    ...extraRows,
  ]
  await page.clock.setFixedTime(new Date(instant))
  await page.route(apiOrigin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json: { server_time: instant, ...json } })
    if (path.endsWith('/read/classes')) return reply({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const full = path.endsWith('/state')
      return reply({ class_id: body.class_id, class_seq: seq, rows, payroll: [], legacy_effects: [],
        agent_batches: body.class_id === DEMO_SCOPE.classId ? batches : [otherClass],
        ...(full ? { operations: { items: [], next: null }, transactions: { items: transactions, next: null } }
          : { full: false, since_seq: body.since_seq, operations: [],
            transactions: transactions.filter(row => row.class_seq > body.since_seq) }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    const [op] = body.ops
    sent.push(op)
    if (effectConflict && op.payload.target_op_id === mark(1).op_id) {
      const { key, rev } = mark(1).changes[0]
      return reply({ class_seq: seq, receipts: [{ op_id: op.op_id, status: 'rejected', code: 'UNDO_CONFLICT',
        current: { reason: 'effect_already_active', effect_id: '合成效果', entity: 'submission', key, rev,
          basis_rev: rev, value: { status: 'on_time', assignment_active: true } },
        changes: [], replayed: false, class_seq: null, committed_at: null, warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }] })
    }
    if (rejectOnce) {
      rejectOnce = false
      batches = batches.map(row => row.batch_id === today.batch_id ? { ...row, op_count: 5 } : row)
      return reply({ class_seq: seq, receipts: [{ op_id: op.op_id, status: 'rejected', code: 'STALE_STATE',
        current: { op_count: 5 }, changes: [], replayed: false, class_seq: null, committed_at: null, warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }] })
    }
    const single = op.type === 'op.undo'
    let changes = []
    const update = (match, fields) => {
      const index = rows.findIndex(match)
      const row = rows[index]
      const next = { ...row, rev: row.rev + 1, prev_rev: row.rev, prev_value: row.value,
        value: { ...row.value, ...fields }, last_op_id: op.op_id }
      rows[index] = next
      changes = [next]
    }
    if (single && op.payload.target_op_id === mark(1).op_id) {
      update(row => row.entity === 'submission' && row.key.task_id === taskId && row.key.student_id === studentIdOf(1),
        { status: 'pending' })
    } else if (op.type === 'task.update') {
      const { task_id, ...fields } = op.payload
      update(row => row.entity === 'task' && row.key.task_id === task_id, fields)
    } else if (op.type === 'correction.set_due') {
      const { correction_id, due_on } = op.payload
      update(row => row.entity === 'correction' && row.key.correction_id === correction_id, { due_on })
    } else if (op.type === 'product.save') {
      const { product_id, ...fields } = op.payload
      update(row => row.entity === 'product' && row.key.product_id === product_id, fields)
    }
    const next = old => ({
      ...old, undone: !single || concurrentBatchUndo,
      members: old.members.map(member => {
        if (member.type.startsWith('task.') || member.type === 'correction.set_due' ||
          ['product.save', 'product.retire'].includes(member.type)) return member
        if (member.op_id === op.payload.target_op_id) {
          return { ...member, result: concurrentBatchUndo ? 'previously_undone' : 'undone', can_undo: false }
        }
        return !single || concurrentBatchUndo ? { ...member, result: 'undone', can_undo: false } : member
      }),
    })
    batches = batches.map(row => row.batch_id === (single ? singleUndoBatch : op.payload.batch_id) ?
      row.batch_id === partial.batch_id ? resolved : next(row) : row)
    return reply({ class_seq: ++seq, receipts: [{
      op_id: op.op_id, status: 'committed', code: 'OK', changes,
      replayed: false, class_seq: seq, committed_at: instant, warnings: [],
      result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
    }] })
  })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(async section => {
    const { demoClass, board, shell } = window.__pptTest
    await demoClass.enter()
    await board.loadConfirmed({ rows: [], token: 'a'.repeat(64) })
    shell.navigate(section)
  }, section)
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  if (section === 'work') await revealWorkFunctions(page)
  if (pin) await page.evaluate(async ({ accountId, pin }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('ppt-revamp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('accountSettings', 'readwrite')
        tx.objectStore('accountSettings').put(pin, [accountId, 'teacherPin'])
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }, { accountId: DEMO_SCOPE.accountId, pin })
  await page.locator('[data-ppt-function="history"]:visible').click()
  return { root: panel(page), sent }
}

function group(root, id) {
  return root.locator('[data-agent-batch="' + id + '"]')
}

async function toggle(root, id) {
  await group(root, id).getByRole('button', { name: /展開|收起/ }).click()
  return group(root, id)
}

async function capture(page, root, stage, sizes) {
  const initial = page.viewportSize()
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    const measure = await root.locator('.ppt-history').evaluate(async node => {
    await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {})))
      const visible = el => el.getClientRects().length > 0
      const buttons = [...node.querySelectorAll('button')].filter(visible)
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      const fonts = []
      while (walker.nextNode()) {
        const text = walker.currentNode
        if (text.textContent.trim() && visible(text.parentElement)) fonts.push(parseFloat(getComputedStyle(text.parentElement).fontSize))
      }
      return { height: Math.min(...buttons.map(el => el.getBoundingClientRect().height)), font: Math.min(...fonts),
        overflow: [...node.querySelectorAll('.ppt-history__scroll, article')].some(el => el.scrollWidth > el.clientWidth) }
    })
    expect(measure.height).toBeGreaterThanOrEqual(44)
    expect(measure.font).toBeGreaterThanOrEqual(13)
    expect(measure.overflow).toBe(false)
    if (process.env.PPT_AGENT_HISTORY_SHOTS) {
      await page.screenshot({ path: process.env.PPT_AGENT_HISTORY_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled' })
    }
  }
  await page.setViewportSize(initial)
}

const sizes = [[1440, 900], [1180, 820], [820, 1180]]

test('預設只列目前班級臺灣當日的點收與加扣分，依成立時間排列', async ({ page }) => {
  const { root } = await enter(page)
  await expect(root.locator('[data-agent-batch] time')).toHaveText(['00:42', '00:18', '00:12', '00:10'])
  await expect(group(root, today.batch_id)).toContainText('點收 1 人、加分 2 人')
  for (const item of [yesterday, ignored, otherClass]) await expect(group(root, item.batch_id)).toHaveCount(0)
  await expect(root.getByLabel('搜尋任務名稱')).toHaveCount(0)
  await capture(page, root, '摘要', sizes)
  const expanded = await toggle(root, today.batch_id)
  await expect(expanded.getByText('測試01')).toBeVisible()
  await expect(button(expanded, '撤銷這筆')).toHaveCount(3)
  await capture(page, root, '展開一批', sizes)
  await toggle(root, settled.batch_id)
  await expect(button(group(root, settled.batch_id), '撤銷這批')).toHaveCount(0)
  await expect(button(group(root, settled.batch_id), '撤銷這筆')).toHaveCount(0)
  await toggle(root, correctable.batch_id)
  await expect(group(root, correctable.batch_id).getByText('可更正', { exact: true })).toBeVisible()
  await expect(button(group(root, correctable.batch_id), '撤銷這批')).toHaveCount(0)
})

test('評語與評量批次列出動作與欄名，展開明細不呈現正文', async ({ page }) => {
  const types = ['comment.save', 'comment.set_lock', 'comment_assessment.save']
  const changes = [
    [{ field: 'observation', before: '合成原觀察', after: '合成新觀察' },
      { field: 'comment', before: '合成原評語', after: '合成新評語' },
      { field: 'motto', before: '合成原箴言', after: '合成新箴言' }],
    [{ field: 'comment_locked', before: false, after: true }],
    [{ field: 'respect_suggestion', before: '合成原建議', after: '合成新建議' },
      { field: 'group_activity', before: '合成原活動', after: '合成新活動' }],
  ]
  const members = types.map((type, index) => ({
    op_id: '合成評語操作' + index, type, student: student(1), student_id: studentIdOf(1), semester: '115-1',
    is_new: true, committed: true, result: 'correctable', can_undo: false, changes: changes[index],
  }))
  const commentBatch = batch('合成正式評語', members, '2026-12-05T16:40:00Z')
  const { root } = await enter(page, { batches: [commentBatch] })
  const card = group(root, commentBatch.batch_id)
  await expect(card).toContainText('改評語 1 人、鎖定評語 1 人、改評量 1 人')
  const detail = await toggle(root, commentBatch.batch_id)
  await expect(detail.getByText('觀察紀錄、評語、箴言 · 115-1', { exact: true })).toBeVisible()
  await expect(detail.getByText('行為、多元表現 · 115-1', { exact: true })).toBeVisible()
  await expect(detail.getByText('可更正', { exact: true })).toHaveCount(3)
  await expect(detail.getByText('記錄', { exact: true })).toHaveCount(0)
  await expect(detail.getByRole('table', { name: '前後值' })).toHaveCount(0)
  expect(await card.getByRole('button', { name: /^前往更正|^撤銷/ }).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(['前往更正：1號 測試01 評語', '前往更正：1號 測試01 評語', '前往更正：1號 測試01 評量'])
  for (const { before, after } of [...changes[0], ...changes[2]]) {
    await expect(root).not.toContainText(before)
    await expect(root).not.toContainText(after)
  }
})

test('一按直接整批撤銷，部分成功後把待處理的人排最前並可查現況', async ({ page }) => {
  const { root, sent } = await enter(page)
  const card = await toggle(root, partial.batch_id)
  await button(card, '撤銷這批').click()
  await expect(card.getByRole('status')).toContainText('已撤銷 1 筆')
  expect(sent.map(op => [op.type, op.payload])).toEqual([
    ['batch.undo', { batch_id: partial.batch_id, expect_op_count: partial.op_count }],
  ])
  await expect(card.getByText('誤撤時，可回原畫面重新記錄。')).toBeVisible()
  await expect(card.locator('[data-agent-result]').first()).toHaveAttribute('data-agent-result', 'changed')
  await expect(card.getByText('先前已撤銷', { exact: true })).toBeVisible()
  await expect(card.getByText('原本未成立', { exact: true })).toBeVisible()
  await expect(card.getByText(/原本 \+5.*手改為 \+2.*目前 0/)).toBeVisible()
  await expect(root.getByRole('button', { name: /反撤|復原|前往更正/ })).toHaveCount(0)
  await capture(page, root, '撤銷部分成功', sizes.slice(0, 2))
  await button(card, '查看現況').first().click()
  await expect(page.getByRole('dialog', { name: /測試05/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await button(card, '查看現況').last().click()
  const passbook = page.getByRole('dialog', { name: /測試06/ }).getByRole('tab', { name: '存摺與操作' })
  await expect(passbook).toHaveAttribute('aria-selected', 'true')
})

test('小野的撤銷另列原動作與學生，失敗時只顯示沒有成立', async ({ page }) => {
  const original = batch('今天被撤', [points(2, { amount: 2, result: 'undone', can_undo: false })],
    today.effective_at)
  const { root } = await enter(page, { batches: [yesterday, original, agentReversal, rejectedReversal] })
  await expect(group(root, yesterday.batch_id)).toHaveCount(0)
  await expect(group(root, rejectedReversal.batch_id)).toContainText('沒有記錄成立')
  const rejected = group(root, rejectedReversal.batch_id).getByRole('button')
  await expect(rejected).toBeDisabled()
  await expect(rejected).not.toHaveAttribute('aria-expanded')
  await expect(group(root, agentReversal.batch_id)).toContainText('撤銷加分 1 人、點收 1 人')
  await capture(page, root, '摘要含小野撤銷列', sizes.slice(1))
  const card = await toggle(root, agentReversal.batch_id)
  await expect(card.getByRole('row').nth(1)).toContainText('2號 測試02加 2 分已撤銷')
  await expect(card.getByRole('row').nth(2)).toContainText('11號 測試11點收：準時已撤銷')
  await expect(card.getByText('誤撤時，可回原畫面重新記錄。')).toBeVisible()
  await expect(card.getByRole('button', { name: /^撤銷這/ })).toHaveCount(0)
  await capture(page, root, '展開小野撤銷列', [sizes[1]])
  const source = await toggle(root, original.batch_id)
  await expect(source.getByRole('cell', { name: '已撤銷', exact: true })).toBeVisible()
})

test('小野撤銷老師的加分可展開，混合撤銷只標示老師原操作並保留取消數', async ({ page }) => {
  const when = today.effective_at
  const undoMember = (id, target, count = 0) => ({
    op_id: id, type: 'op.undo', is_new: true, committed: true, can_undo: false,
    undo_targets: [target], cancelled_proposal_count: count,
  })
  const { root } = await enter(page, { batches: [
    batch('撤銷老師一筆', [undoMember('撤銷老師加分', points(1, { by: 'teacher' }))], when),
    batch('撤銷混合', [
      undoMember('撤銷小野原操作', points(2)),
      undoMember('撤銷老師原操作', points(3, { by: 'teacher' }), 1),
    ], when),
  ] })
  const single = group(root, '撤銷老師一筆')
  const toggleSingle = single.getByRole('button', { name: /撤銷加分 1 人，其中 1 筆是你在網站上記的/ })
  await expect(toggleSingle).toContainText('已撤銷 1 筆')
  await expect(toggleSingle).toBeEnabled()
  await toggleSingle.click()
  const teacherRow = single.getByRole('row').filter({ hasText: '測試01' })
  await expect(teacherRow.getByRole('cell', { name: /加 5 分.*你在網站上記的/ })).toBeVisible()
  await expect(teacherRow.getByRole('cell', { name: '已撤銷', exact: true })).toBeVisible()

  const mixed = group(root, '撤銷混合')
  await mixed.getByRole('button', { name: /撤銷加分 2 人，其中 1 筆是你在網站上記的/ }).click()
  await expect(mixed.getByText('你在網站上記的', { exact: true })).toHaveCount(1)
  await expect(mixed.getByRole('row').filter({ hasText: '測試03' })).toContainText('你在網站上記的')
  await expect(mixed.getByText('1 筆學生點收待確認已取消', { exact: true })).toBeVisible()
})

test('撤銷老師發薪與確認點收顯示動作名稱及受影響學生', async ({ page }) => {
  const when = today.effective_at
  const undoMember = (type, fields) => ({
    op_id: '撤銷' + type, type: 'op.undo', is_new: true, committed: true, can_undo: false,
    undo_targets: [{ op_id: '原操作' + type, type, by: 'teacher', ...fields }],
  })
  const { root } = await enter(page, { batches: [batch('撤銷發薪與點收', [
    undoMember('payroll.run', { reversal_amounts: [{ student: student(1), amount: -8 }, { student: student(2), amount: -6 }] }),
    undoMember('duty.pay', { reversal_amounts: [{ student: student(3), amount: -3 }] }),
    undoMember('confirmation.confirm', { student: student(4), amount: -5 }),
  ], when)] })
  const card = group(root, '撤銷發薪與點收')
  await card.getByRole('button', {
    name: /撤銷.*發放薪資 2 人.*發放值日薪資 1 人.*確認學生點收 1 人.*其中 3 筆是你在網站上記的/,
  }).click()
  for (const text of ['1號 測試01 -8', '2號 測試02 -6', '3號 測試03 -3']) {
    await expect(card.getByText(text, { exact: true })).toBeVisible()
  }
  await expect(card.getByRole('row').filter({ hasText: '測試04' })).toContainText('確認學生點收')
})

test('直接單筆撤銷會還原繳交狀態並隱藏該筆按鈕', async ({ page }) => {
  const { root, sent } = await enter(page)
  const card = await toggle(root, today.batch_id)
  const row = card.locator('[data-agent-result]').filter({ hasText: '測試01' })
  await button(row, '撤銷這筆').click()
  await expect(row.getByText('已撤銷', { exact: true })).toBeVisible()
  await expect(button(row, '撤銷這筆')).toHaveCount(0)
  expect(sent.map(op => [op.type, op.payload])).toEqual([['op.undo', { target_op_id: mark(1).op_id }]])
  const stored = await page.evaluate(async key => {
    const { rows } = await window.__pptTest.studentMode.inspect()
    return rows.find(row => row.entity === 'submission' && row.key.task_id === key)?.value.status
  }, taskId)
  expect(stored).toBe('pending')
})

test('整批撤銷遇到舊筆數會刷新，重按才使用新的成立數', async ({ page }) => {
  const { root, sent } = await enter(page, { stale: true })
  const card = await toggle(root, today.batch_id)
  await button(card, '撤銷這批').click()
  await expect(root.getByRole('alert')).toContainText('資料已變更')
  expect(sent.map(op => op.payload.expect_op_count)).toEqual([4])
  await button(card, '撤銷這批').click()
  await expect(card.getByRole('status')).toContainText('已撤銷 3 筆')
  expect(sent.map(op => op.payload.expect_op_count)).toEqual([4, 5])
})

test('今天沒有可顯示的動作時給空畫面，也能切到舊歷史', async ({ page }) => {
  const { root } = await enter(page, { batches: [yesterday, ignored] })
  await expect(root.getByText('小野今天還沒有動作')).toBeVisible()
  await button(root, '過期任務').click()
  await expect(root.getByLabel('搜尋任務名稱')).toBeVisible()
})

test('點收效果重新生效且繳交基準未變時，只標該筆衝突並在重開與重整後保留', async ({ page }) => {
  const { root } = await enter(page, { effectConflict: true })
  const card = await toggle(root, today.batch_id)
  const row = card.getByRole('row').filter({ hasText: '測試01' })
  await button(row, '撤銷這筆').click()
  await expect(root.getByRole('alert')).toHaveText('資料已變更，請核對更新後的紀錄。')

  async function expectConflictRow() {
    await expect(row.getByText('後來被改過')).toBeVisible()
    await expect(button(row, '查看現況')).toBeVisible()
    await expect(button(row, '撤銷這筆')).toHaveCount(0)
    await expect(button(card, '撤銷這批')).toBeEnabled()
    await expect(button(card, '撤銷這筆')).toHaveCount(2)
    for (const undo of await button(card, '撤銷這筆').all()) await expect(undo).toBeEnabled()
  }

  await expectConflictRow()
  await capture(page, root, '效果衝突後', [[1180, 820]])
  await button(root, '關閉').click()
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="history"]:visible').click()
  await toggle(root, today.batch_id)
  await expectConflictRow()
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="history"]:visible').click()
  await toggle(root, today.batch_id)
  await expectConflictRow()
})

test('單筆效果衝突後，同批另一筆仍可單筆撤銷成功', async ({ page }) => {
  const { root, sent } = await enter(page, { effectConflict: true })
  const card = await toggle(root, today.batch_id)
  const row = seat => card.getByRole('row').filter({ hasText: '測試0' + seat })
  await button(row(1), '撤銷這筆').click()
  await expect(root.getByRole('alert')).toHaveText('資料已變更，請核對更新後的紀錄。')
  await button(row(2), '撤銷這筆').click()
  await expect(row(2).getByText('已撤銷', { exact: true })).toBeVisible()
  await expect(row(1).getByText('後來被改過')).toBeVisible()
  await expect(button(card, '撤銷這批')).toBeEnabled()
  expect(sent.map(op => [op.type, op.payload])).toEqual([
    ['op.undo', { target_op_id: mark(1).op_id }],
    ['op.undo', { target_op_id: points(2).op_id }],
  ])
})

test('單筆撤銷成立後讀到另一分頁已撤銷整批，結束等待並解鎖其他批次', async ({ page }) => {
  const { root, sent } = await enter(page, { concurrentBatchUndo: true })
  const card = await toggle(root, today.batch_id)
  const row = card.getByRole('row').filter({ hasText: '測試01' })
  await button(row, '撤銷這筆').click()
  await expect(row.getByText('先前已撤銷', { exact: true })).toBeVisible()
  await expect(card.getByRole('status')).not.toHaveText('正在撤銷…')
  expect(sent.map(op => [op.type, op.payload])).toEqual([['op.undo', { target_op_id: mark(1).op_id }]])
  const other = await toggle(root, partial.batch_id)
  await expect(button(other, '撤銷這批')).toBeEnabled()
  for (const undo of await button(other, '撤銷這筆').all()) await expect(undo).toBeEnabled()
})

test('撤銷結果橫幅與收合列顯示同一份先前已撤銷筆數', async ({ page }) => {
  const { root } = await enter(page)
  const card = await toggle(root, partial.batch_id)
  await button(card, '撤銷這批').click()
  const counts = '已撤銷 1 筆，先前已撤銷 1 筆，2 筆需處理'
  await expect(card.getByRole('status').locator('strong')).toHaveText(counts)
  await toggle(root, partial.batch_id)
  await expect(card.getByRole('button', { name: /展開/ })).toContainText(counts)
})

test('七天選單以臺灣日期切換，跨午夜保留範圍內日期', async ({ page }) => {
  await page.clock.install({ time: new Date(instant) })
  const old = batch('七天前', [mark(12)], '2026-11-29T15:59:59Z')
  const { root } = await enter(page, { batches: [today, yesterday, old] })
  const date = root.getByRole('combobox', { name: '日期' })
  await expect(date).toHaveValue('2026-12-06')
  await expect(date.getByRole('option')).toHaveText([
    '今天 · 12/6（日）', '昨天 · 12/5（六）', '12/4（五）', '12/3（四）', '12/2（三）', '12/1（二）', '11/30（一）',
  ])
  const reads = []
  page.on('request', request => {
    if (request.url().startsWith(apiOrigin + '/api/v2/read/')) reads.push(request.url())
  })
  await date.selectOption('2026-12-05')
  await expect(group(root, yesterday.batch_id)).toBeVisible()
  await expect(group(root, old.batch_id)).toHaveCount(0)
  await date.selectOption('2026-12-04')
  await expect(root.getByText('小野這天沒有動作')).toBeVisible()
  expect(reads).toEqual([])
  await page.clock.setFixedTime(new Date('2026-12-06T16:00:00Z'))
  await page.clock.fastForward(60_001)
  await expect(date.getByRole('option').first()).toHaveText('今天 · 12/7（一）')
  await expect(date).toHaveValue('2026-12-04')
  await date.selectOption('2026-12-01')
  await page.clock.setFixedTime(new Date('2026-12-07T16:00:00Z'))
  await page.clock.fastForward(60_001)
  await expect(date).toHaveValue('2026-12-08')
})

const schoolwork = (type, fields = {}) => ({
  op_id: type, type, task_id: '合成作業甲', task_title: '合成作業甲', student: null,
  is_new: true, committed: true, result: 'correctable', can_undo: false, changes: [], point_changes: [], ...fields,
})
const correction = (type, seat, fields = {}) => schoolwork(type, {
  op_id: type + seat, student: student(seat), correction_id: '合成訂正' + seat, round: 2,
  result: 'committed', can_undo: true, ...fields,
})
const schoolBatch = (id, members) => batch(id, members, today.effective_at)

test('展開點收及撤銷後逐筆顯示取消數，整批合計只出現一次且零筆不顯示', async ({ page }) => {
  const point = seat => mark(seat, { task_title: '合成取消提議作業' })
  const reversal = (type, count, undo_targets) => ({
    op_id: type, type, is_new: true, committed: true, can_undo: false,
    cancelled_proposal_count: count, undo_targets,
  })
  const { root } = await enter(page, { batches: [
    schoolBatch('合成取消點收', [
      { ...point(1), cancelled_proposal_count: 1 }, { ...point(2), cancelled_proposal_count: 0 },
    ]),
    schoolBatch('合成取消單撤', [reversal('op.undo', 1, [point(3)])]),
    schoolBatch('合成取消整撤', [reversal('batch.undo', 2, [point(4), point(5)])]),
  ] })
  for (const [id, count, seat] of [
    ['合成取消點收', 1, 1], ['合成取消單撤', 1, 3], ['合成取消整撤', 2, 4],
  ]) {
    const expanded = await toggle(root, id)
    const detail = expanded.locator('tr.ppt-agent-history__values')
    await expect(detail).toHaveCount(1)
    await expect(detail.getByText(count + ' 筆學生點收待確認已取消', { exact: true })).toBeVisible()
    await expect(detail.locator('xpath=preceding-sibling::tr[1]')).toContainText(student(seat).name)
  }
})

test('作業以份、訂正以人計入批次標題，只計已成立的對象', async ({ page }) => {
  const create = schoolwork('task.create')
  const { root } = await enter(page, { batches: [
    schoolBatch('純新增', [create, { ...create, op_id: '重複作業' }]),
    schoolBatch('純期限', [correction('correction.set_due', 1, { result: 'correctable', can_undo: false })]),
    schoolBatch('混合', [correction('correction.require', 1), correction('correction.require', 2),
      correction('correction.require', 3), create]),
    schoolBatch('未成立', [{ ...create, committed: false, result: 'not_committed' }]),
  ] })
  for (const [id, title] of [
    ['純新增', '新增作業 1 份'], ['純期限', '改訂正期限 1 人'],
    ['混合', '新增作業 1 份、要求訂正 3 人'], ['未成立', '沒有記錄成立'],
  ]) await expect(group(root, id)).toContainText(title)
})

const change = (field, before, after) => ({ field, before, after })
const createdTask = schoolwork('task.create', { changes: [
  { field: 'title', after: '合成作業甲' }, { field: 'due_on', after: '2026-12-08' },
  { field: 'assignee_ids', after: [studentIdOf(1), studentIdOf(2)] },
] })
const editedTask = schoolwork('task.update', { changes: [
  change('due_on', '2026-12-07', '2026-12-08'), change('page_text', '第 24～25 頁', null),
  change('comment_body', '合成私密正文甲', '合成私密正文乙'),
] })
const voidedTask = schoolwork('task.void', {
  task_id: '合成作業乙', task_title: '合成作業乙', changes: [change('voided', false, true)],
  reversal_amounts: [{ student: student(1), amount: -7 }, { student: student(2), amount: 5 }],
  cancelled_proposal_count: 1, unresolved_legacy_effect_count: 2,
})
const restoredTask = schoolwork('task.restore', { changes: [change('voided', true, false)] })
const correctionDue = correction('correction.set_due', 1, {
  result: 'correctable', can_undo: false, changes: [change('due_on', '2026-12-08', null)],
})
const correctableBatches = [
  schoolBatch('混合學務', [createdTask, correction('correction.require', 1), correction('correction.mark_returned', 2),
    correction('correction.confirm', 3), correction('correction.redo', 4), correction('correction.cancel', 5)]),
  schoolBatch('作業修改', [editedTask]),
  schoolBatch('作廢與恢復', [voidedTask, restoredTask]),
  batch('昨天期限', [correctionDue], yesterday.effective_at),
]
const correct = (root, subject = '合成作業甲') => button(root, '前往更正：' + subject)

test('十種學務動作逐筆顯示，只有訂正的可撤銷操作會被整批撤銷', async ({ page }) => {
  const { root } = await enter(page, { batches: correctableBatches })
  await expect(root.getByText('修改前', { exact: true })).toHaveCount(0)
  const mixed = await toggle(root, '混合學務')
  await expect(mixed.getByRole('cell', { name: '新增作業 合成作業甲' })).toBeVisible()
  await expect(mixed.getByText('尚未建立')).toBeVisible()
  await expect(mixed.getByText('合成作業甲 · 截止 12/8 · 指定 2 人')).toBeVisible()
  await expect(correct(mixed)).toBeVisible()
  for (const name of ['要求訂正', '標記已交回訂正', '確認訂正', '退回重訂', '取消訂正']) {
    const row = mixed.getByRole('row').filter({ hasText: name + ' 合成作業甲 · 第 2 輪' })
    await expect(button(row, '撤銷這筆')).toBeVisible()
  }
  await button(mixed, '撤銷這批').click()
  await expect(mixed.getByRole('cell', { name: '已撤銷', exact: true })).toHaveCount(5)
  await expect(mixed.getByRole('cell', { name: '可更正' })).toBeVisible()
  await expect(correct(mixed)).toBeVisible()
  await expect(mixed.getByRole('button', { name: /^撤銷這/ })).toHaveCount(0)

  const edited = await toggle(root, '作業修改')
  await expect(edited.getByText('修改前', { exact: true })).toBeVisible()
  await expect(edited.getByText('修改後', { exact: true })).toBeVisible()
  for (const value of ['截止日', '12/7（一）', '12/8（二）', '頁碼', '第 24～25 頁', '（空白）']) {
    await expect(edited.getByText(value, { exact: true })).toBeVisible()
  }
  await expect(edited.getByText(/任務名稱|發布日|合成私密正文/)).toHaveCount(0)
  await expect(edited.getByRole('button', { name: /^撤銷這/ })).toHaveCount(0)
  await expect(correct(edited)).toBeVisible()

  const lifecycle = await toggle(root, '作廢與恢復')
  await expect(lifecycle.getByRole('cell', { name: '可更正' })).toHaveCount(2)
  await expect(correct(lifecycle, '合成作業乙')).toBeVisible()
  await expect(correct(lifecycle)).toBeVisible()
  await expect(lifecycle.getByRole('button', { name: /^撤銷這/ })).toHaveCount(0)
  for (const value of ['狀態', '使用中', '已作廢']) {
    await expect(lifecycle.getByText(value, { exact: true })).toHaveCount(2)
  }
  for (const value of ['1號 測試01 -7', '2號 測試02 +5', '1 筆學生點收待確認已取消', '2 筆舊紀錄的扣分還沒裁決，這次沒有退']) {
    await expect(lifecycle.getByText(value, { exact: true })).toBeVisible()
  }
  await root.getByRole('combobox', { name: '日期' }).selectOption('2026-12-05')
  const due = await toggle(root, '昨天期限')
  await expect(due.getByRole('cell', { name: '改訂正期限 合成作業甲 · 第 2 輪' })).toBeVisible()
  await expect(due.getByRole('cell', { name: '可更正' })).toBeVisible()
  await expect(due.getByText('未設定')).toBeVisible()
  await expect(correct(due, '合成作業甲 · 第 2 輪')).toBeVisible()
  await expect(due.getByRole('button', { name: /^撤銷這/ })).toHaveCount(0)
})

const projectedTask = (title, fields) => ({
  entity: 'task', key: { task_id: title }, rev: 4,
  value: { title, due_on: '2026-12-09', published_on: '2026-12-04', task_type: '作業',
    page_text: '第 31 頁', voided: false, ...fields },
})
const projectedRound = (correction_id, round, fields) => ({
  entity: 'correction', key: { correction_id }, rev: 3, basis_rev: 1,
  value: { task_id: '合成作業甲', student_id: studentIdOf(1), status: 'required',
    round, due_on: '2026-12-09', ...fields },
})
const schoolRows = [
  projectedTask('合成作業甲', { title: '合成作業甲現況' }), projectedTask('合成作業乙', { voided: true }),
  projectedRound('合成訂正1', 2), projectedRound('合成第一輪', 1, { status: 'cancelled', due_on: null }),
]
const previousEdit = batch('昨天作業', [editedTask], '2026-12-05T13:17:00Z')
const previousVoidedEdit = batch('昨天改過已作廢作業', [{
  ...editedTask, task_id: '合成作業乙', task_title: '合成作業乙',
}], '2026-12-05T13:16:00Z')
const changedCorrection = batch('訂正後來被改過', [correction('correction.require', 1, {
  correction_id: '合成第一輪', round: 1, result: 'changed', can_undo: false, transaction_id: '合成交易',
})], '2026-12-05T13:15:00Z')
const returnToSummary = root => button(root, '回到小野摘要')
const editDialog = page => page.getByRole('dialog', { name: '編輯', exact: true })
const correctionPassport = page => page.getByRole('dialog', { name: /測試01/ })
const roundRow = (root, id = '合成訂正1') => root.locator('[data-correction-id="' + id + '"]')
const dateMenu = root => root.getByRole('combobox', { name: '日期' })

test('地圖上的作業更正能存目前投影，回摘要保留昨天、展開、捲動與焦點', async ({ page }) => {
  const filler = Array.from({ length: 18 }, (_, index) =>
    batch('合成批次' + index, [mark(1)], '2026-12-05T14:00:00Z'))
  const { root, sent } = await enter(page, { section: 'map', extraRows: schoolRows,
    batches: [...filler, previousEdit, previousVoidedEdit, ...correctableBatches] })
  await dateMenu(root).selectOption('2026-12-05')
  const previous = await toggle(root, '昨天作業')
  await expect(previous.getByText('12/7（一）')).toBeVisible()
  const opener = correct(previous)
  await opener.scrollIntoViewIfNeeded()
  const scroll = () => root.locator('.ppt-agent-history').evaluate(node => node.scrollTop)
  const savedScroll = await scroll()
  expect(savedScroll).toBeGreaterThan(0)
  await opener.click()
  const edit = editDialog(page)
  await expect(edit.getByLabel('任務名稱')).toHaveValue('合成作業甲現況')
  await expect(edit.getByLabel('頁碼')).toHaveValue('第 31 頁')
  await expect(edit.getByLabel('截止日')).toHaveValue('2026/12/09')
  await returnToSummary(edit).click()
  await expect(opener).toBeFocused()
  await expect(dateMenu(root)).toHaveValue('2026-12-05')
  await expect(previous.getByRole('table', { name: '逐筆明細' })).toBeVisible()
  expect(await scroll()).toBe(savedScroll)
  await opener.click()
  await edit.getByLabel('任務名稱').fill('合成作業甲手動更正')
  await button(edit, '儲存變更').click()
  await expect(opener).toBeFocused()
  await expect.poll(() => sent.at(-1)).toMatchObject({
    type: 'task.update', payload: { task_id: '合成作業甲', title: '合成作業甲手動更正' },
  })
  await opener.click()
  await expect(edit.getByLabel('任務名稱')).toHaveValue('合成作業甲手動更正')
  await returnToSummary(edit).click()

  const voidedEdit = await toggle(root, '昨天改過已作廢作業')
  await correct(voidedEdit, '合成作業乙').click()
  const overview = page.getByRole('dialog', { name: '任務總覽' })
  const voidedCard = overview.locator('[data-task-overview-card="合成作業乙"]')
  await expect(button(voidedCard, '恢復')).toBeFocused()
  await expect(overview.getByRole('button', { name: /^已作廢/ })).toHaveAttribute('aria-pressed', 'true')
  await returnToSummary(overview).click()

  await dateMenu(root).selectOption('2026-12-06')
  const create = await toggle(root, '混合學務')
  await correct(create).click()
  await expect(edit.getByLabel('任務名稱')).toHaveValue('合成作業甲手動更正')
  await returnToSummary(edit).click()
  const lifecycle = await toggle(root, '作廢與恢復')
  await correct(lifecycle, '合成作業乙').click()
  await expect(button(voidedCard, '恢復')).toBeFocused()
  await returnToSummary(overview).click()
  await correct(lifecycle).click()
  await expect(button(overview.locator('[data-task-overview-card="合成作業甲"]'), '作廢')).toBeFocused()
  await returnToSummary(overview).click()
  await expect(correct(lifecycle)).toBeFocused()
})

test('護照定位到指定訂正輪次，改期限存檔後焦點留在該輪', async ({ page }) => {
  const { root, sent } = await enter(page, { extraRows: schoolRows, batches: [...correctableBatches, changedCorrection] })
  await dateMenu(root).selectOption('2026-12-05')
  const due = await toggle(root, '昨天期限')
  const opener = correct(due, '合成作業甲 · 第 2 輪')
  await opener.click()
  const passport = correctionPassport(page)
  const round = roundRow(passport)
  await expect(round.getByRole('heading')).toBeFocused()
  await expect(round.getByText('期限 12/9（三）')).toBeVisible()
  await button(round, '改期限').click()
  const form = page.getByRole('dialog', { name: '改期限', exact: true })
  const input = form.getByLabel('期限（可空白）')
  await expect(input).toHaveValue('2026/12/09')
  await input.fill('2026-12-10')
  await button(form, '儲存變更').click()
  await expect(round.getByText('期限 12/10（四）')).toBeVisible()
  await expect(round.locator(':focus')).toHaveCount(1)
  await expect.poll(() => sent.at(-1)).toMatchObject({
    type: 'correction.set_due', payload: { correction_id: '合成訂正1', due_on: '2026-12-10' },
  })
  await returnToSummary(passport).click()
  await expect(opener).toBeFocused()
  const changed = await toggle(root, '訂正後來被改過')
  await button(changed, '查看現況').click()
  const first = roundRow(passport, '合成第一輪')
  await expect(first.getByRole('heading')).toBeFocused()
  await expect(button(first, '改期限')).toHaveCount(0)
  await returnToSummary(passport).click()
  await expect(button(changed, '查看現況')).toBeFocused()
})

test('只有被小野改過的落點顯示當時的修改前值', async ({ page }) => {
  const { root } = await enter(page, { batches: [...correctableBatches, previousEdit], extraRows: [
    ...schoolRows, projectedTask('合成今日作業', { due_on: '2026-12-05' }),
  ] })
  const edit = editDialog(page)
  const original = root => root.getByText(/^小野修改前：/)
  const create = await toggle(root, '混合學務')
  await correct(create).click()
  await expect(edit.getByLabel('任務名稱')).toHaveValue('合成作業甲現況')
  await expect(original(edit)).toHaveCount(0)
  await returnToSummary(edit).click()
  await dateMenu(root).selectOption('2026-12-05')
  const edited = await toggle(root, '昨天作業')
  await correct(edited).click()
  await expect(original(edit)).toHaveText('小野修改前：截止日 12/7（一）、頁碼 第 24～25 頁')
  await expect(edit.getByLabel('截止日')).toHaveValue('2026/12/09')
  await returnToSummary(edit).click()

  const due = await toggle(root, '昨天期限')
  await correct(due, '合成作業甲 · 第 2 輪').click()
  const passport = correctionPassport(page)
  await expect(original(roundRow(passport))).toHaveText('小野修改前：期限 12/8（二）')
  await expect(original(passport)).toHaveCount(1)
  await returnToSummary(passport).click()
  await button(root, '關閉').click()

  const todayCard = page.locator('[data-ppt-task="合成今日作業"]')
  await todayCard.getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '編輯', exact: true }).click()
  await expect(edit.getByLabel('任務名稱')).toHaveValue('合成今日作業')
  await expect(original(edit)).toHaveCount(0)
  await button(edit, '關閉').click()
  await page.locator('.ppt-plaza-card[data-ppt-student="' + studentIdOf(1) + '"]').click()
  await expect(button(roundRow(passport), '改期限')).toBeVisible()
  await expect(original(passport)).toHaveCount(0)
})

const schoolworkSizes = [[1440, 900], [1180, 820], [390, 844]]
const technicalText = /\b(?:[a-z][a-z0-9]*_[a-z0-9_]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+|[a-z][a-z_]*\.[a-z][a-z_]+|OP-\d+)\b/

async function inspectSchoolworkScreen(page, root, stage, width, { shot = true } = {}) {
  await expect(root).toBeVisible()
  const metrics = await root.evaluate(async node => {
    await Promise.all(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    const fonts = []
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (text.textContent.trim() && visible(text.parentElement)) {
        fonts.push(parseFloat(getComputedStyle(text.parentElement).fontSize))
      }
    }
    const inputs = [...node.querySelectorAll('input, select')].filter(visible)
    const text = [node.innerText, ...inputs.map(input => input.selectedOptions?.[0]?.textContent ??
      (['text', 'date'].includes(input.type) ? input.value || input.placeholder : ''))].join('\n')
    const containers = [node, ...node.querySelectorAll(
      '.ppt-dialog__body, .ppt-agent-history, .ppt-task-overview__scroll, .ppt-passport-main, article, .ppt-passport-correction')]
    return {
      text, font: Math.min(...fonts),
      overflow: containers.filter(visible).some(element => element.scrollWidth > element.clientWidth),
    }
  })
  const name = stage + ' ' + width
  expect.soft(metrics.text, name).not.toMatch(technicalText)
  expect.soft(metrics.font, name + ' 字級').toBeGreaterThanOrEqual(13)
  expect.soft(await root.locator('button, select').evaluateAll(undersizedControls), name + ' 可點範圍').toEqual([])
  expect.soft(metrics.overflow, name + ' 橫向捲動').toBe(false)
  if (shot && process.env.PPT_SCHOOLWORK_HISTORY_SHOTS) {
    await page.screenshot({
      path: process.env.PPT_SCHOOLWORK_HISTORY_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled',
    })
  }
}

test('學務摘要與更正落點在三種寬度通過可見文字及尺寸檢查', async ({ browser, baseURL }) => {
  test.setTimeout(90_000)
  const hiddenFields = [
    change('internal_error', 'SCOPE_FORBIDDEN', 'OP-99'),
    change('comment_body', '合成私密正文甲', 'task.void'),
  ]
  const tampered = { ...previousEdit, members: [{ ...editedTask, changes: [...editedTask.changes, ...hiddenFields] }] }
  for (const [width, height] of schoolworkSizes) {
    const context = await browser.newContext({ baseURL, viewport: { width, height }, timezoneId: 'America/Los_Angeles' })
    const screen = await context.newPage()
    const { root } = await enter(screen, { extraRows: schoolRows,
      batches: [...correctableBatches, tampered, changedCorrection] })
    const check = (stage, dialog = root, opts) => inspectSchoolworkScreen(screen, dialog, stage, width, opts)
    await expect(group(root, '混合學務')).toBeVisible()
    await check('摘要')
    const mixed = await toggle(root, '混合學務')
    await check('展開混合批次')
    await correct(mixed).click()
    await check('新增作業落點', editDialog(screen), { shot: false })
    await returnToSummary(editDialog(screen)).click()
    await button(mixed, '撤銷這批').click()
    await expect(mixed.getByRole('status')).toContainText('已撤銷 5 筆')
    await check('整批撤銷後')
    await toggle(root, '作業修改')
    await check('作業前後值')
    const lifecycle = await toggle(root, '作廢與恢復')
    await lifecycle.getByText('2 筆舊紀錄的扣分還沒裁決，這次沒有退').scrollIntoViewIfNeeded()
    await check('作廢後果')
    const overview = screen.getByRole('dialog', { name: '任務總覽' })
    for (const [subject, action] of [['合成作業乙', '恢復'], ['合成作業甲', '作廢']]) {
      await correct(lifecycle, subject).click()
      await expect(button(overview.locator('[data-task-overview-card="' + subject + '"]'), action)).toBeFocused()
      await check(action + '總覽落點', overview, { shot: false })
      await returnToSummary(overview).click()
    }
    await dateMenu(root).selectOption('2026-12-05')
    await check('昨天')
    const edited = await toggle(root, '昨天作業')
    await expect(edited.getByText(/合成私密正文/)).toHaveCount(0)
    await correct(edited).click()
    await expect(editDialog(screen).getByText(/^小野修改前：/)).toBeVisible()
    await check('作業落點附修改前', editDialog(screen))
    await returnToSummary(editDialog(screen)).click()
    const due = await toggle(root, '昨天期限')
    await check('訂正期限前後值')
    await correct(due, '合成作業甲 · 第 2 輪').click()
    const passport = correctionPassport(screen)
    const round = roundRow(passport)
    await expect(round.getByRole('heading')).toBeFocused()
    await check('訂正落點', passport)
    await button(round, '改期限').click()
    const form = screen.getByRole('dialog', { name: '改期限', exact: true })
    await check('改期限表單', form, { shot: false })
    await button(form, '取消').click()
    await returnToSummary(passport).click()
    const changed = await toggle(root, '訂正後來被改過')
    await button(changed, '查看現況').click()
    await expect(roundRow(passport, '合成第一輪').getByRole('heading')).toBeFocused()
    await check('訂正後來被改過', passport, { shot: false })
    await returnToSummary(passport).click()
    await dateMenu(root).selectOption('2026-12-04')
    await expect(root.getByText('小野這天沒有動作')).toBeVisible()
    await check('空日')
    await context.close()
  }
})

const ledgerShopSizes = [[1440, 900], [1180, 820], [390, 844]]
const ledgerTechnicalText = /\b(?:name|icon|price|stock|description|disabled|amount|point|fish|cookie|held|used|returned|changed|correctable|undone|unavailable|NOT_FOUND|STALE_STATE|SCOPE_FORBIDDEN|UNDO_CONFLICT)\b/

async function inspectLedgerShopScreen(page, dialog, stage, width) {
  await inspectSchoolworkScreen(page, dialog, stage, width, { shot: false })
  const metrics = await dialog.evaluate(node => {
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
    const controls = [...node.querySelectorAll('button, input, select, summary')].filter(visible)
    const containers = [...node.querySelectorAll('.ppt-settings__scroll, .ppt-settings__product, .ppt-passport-side, .ppt-passbook-table')]
    return {
      texts: [node.innerText, ...controls.map(control => control.selectedOptions?.[0]?.textContent ??
        (control.type === 'text' ? control.value : ''))].join('\n'),
      font: Math.min(...controls.map(control => parseFloat(getComputedStyle(control).fontSize))),
      overflow: containers.filter(visible).some(element => element.scrollWidth > element.clientWidth),
    }
  })
  const name = stage + ' ' + width
  expect.soft(metrics.texts, name).not.toMatch(ledgerTechnicalText)
  expect.soft(metrics.font, name + ' 控制項字級').toBeGreaterThanOrEqual(13)
  expect.soft(await dialog.locator('button, select, summary').evaluateAll(undersizedControls), name + ' 控制項可點範圍').toEqual([])
  expect.soft(metrics.overflow, name + ' 落點橫向捲動').toBe(false)
  if (process.env.PPT_LEDGER_SHOP_HISTORY_SHOTS) {
    await page.screenshot({
      path: process.env.PPT_LEDGER_SHOP_HISTORY_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled',
    })
  }
}

test('交易商店摘要及三種落點在三種寬度符合文字與尺寸守則', async ({ browser, baseURL }) => {
  test.setTimeout(90_000)
  const when = today.effective_at
  const batches = [
    batch('量測混合', [adjusted, bought, used, clearedProduct], when), batch('量測更正', [adjusted], when),
    batch('量測商品', [clearedProduct, priceEdited, currencyEdited, created].map((member, index) =>
      ({ ...member, op_id: '合成量測商品' + index })), when),
    batch('量測停用與上架', [{ ...retired, product: disabledProduct }, reopenedProduct], when),
    batch('量測變更', changedLedger, when),
  ]
  for (const [width, height] of ledgerShopSizes) {
    const context = await browser.newContext({ baseURL, viewport: { width, height }, timezoneId: 'America/Los_Angeles' })
    const page = await context.newPage()
    try {
      const { root } = await enter(page, { batches, transactions: historyTransactions,
        extraRows: [...productLocationRows, ...itemLocationRows.slice(ledgerRows.length)] })
      const check = (stage, dialog = root) => inspectLedgerShopScreen(page, dialog, stage, width)
      await expect(group(root, '量測混合')).toBeVisible()
      await check('摘要')
      await toggle(root, '量測混合')
      await check('展開交易商店混合批次')
      await toggle(root, '量測更正')
      await check('更正點數')
      const products = await toggle(root, '量測商品')
      await expect(products.getByText('15 小魚乾', { exact: true })).toBeVisible()
      await check('商品前後值')
      const settings = shopSettings(page)
      await button(products, '前往更正：合成書籤').first().click()
      await expect(originalProduct(settings)).toBeVisible()
      await check('商店設定落點附修改前', settings)
      await returnToSummary(settings).click()
      const lifecycle = await toggle(root, '量測停用與上架')
      await check('停用與重新上架')
      await button(lifecycle, '前往更正：合成停用書籤').click()
      await expect(button(productDestination(settings), '重新啟用')).toBeFocused()
      await check('停用商品落點', settings)
      await returnToSummary(settings).click()
      const mixed = await toggle(root, '量測混合')
      await button(mixed, '撤銷這批').click()
      await expect(mixed.locator('[data-agent-result="undone"]')).toHaveCount(3)
      await check('整批撤銷後')
      const changed = await toggle(root, '量測變更')
      await check('後來被改過')
      const passport = correctionPassport(page)
      const target = text => changed.locator('[data-agent-result="changed"]').filter({ hasText: text })
      await button(target('更正點數'), '查看現況').click()
      await expect(passport.locator('[data-transaction-id="' + adjusted.root_transaction_id + '"]')).toBeFocused()
      await check('存摺落點', passport)
      await returnToSummary(passport).click()
      await button(target('目前在背包'), '查看現況').click()
      await expect(passport.locator('[data-item-id="' + ledgerItem + '"]')).toBeFocused()
      await check('背包落點', passport)
      await returnToSummary(passport).click()
      await button(target('使用道具合成書籤後來被改過目前已退貨'), '查看現況').click()
      await expect(passport.getByRole('heading', { name: /^道具背包/ })).toBeFocused()
      await check('道具已離開背包落點', passport)
    } finally {
      await context.close()
    }
  }
})
