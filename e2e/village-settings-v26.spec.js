import { expect, test } from '@playwright/test'
import process from 'node:process'
import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const show = (dialog, name) => dialog.getByRole('tab', { name, exact: true }).click({ timeout: 2000 })
const panel = dialog => dialog.getByRole('tabpanel')
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const save = dialog => button(dialog, '儲存設定').click()
const setting = (key, value) => ({ entity: 'setting', key: { key }, rev: 1, value: { value } })
const rule = (id, value) => ({
  entity: 'rule', key: { rule_id: id }, rev: 2,
  value: { kind: 'manual', event: null, category: '上課', icon: null, disabled: false, ...value },
})
const product = {
  entity: 'product', key: { product_id: '舊商品' }, rev: 3,
  value: { name: '舊鉛筆', icon: '✏️', stock: null, initial_stock: 20, price: 1.5, price_unit: 'point', description: null, disabled: false },
}
const settingsRows = [
  setting('ruleCategories', [{ id: '上課類別', name: '上課', icon: '📚' }, { id: '生活類別', name: '生活', icon: '🐱' }]),
  setting('shopMeta', { name: '橘喵商店', icon: '🐱' }),
  setting('currency', { base: { name: '積分', icon: '💎' }, tier1: { name: '小魚乾', rate: 100, icon: '🐟' },
    tier2: { name: '貓餅乾', rate: 1000, icon: '🍪' } }),
  setting('currentSemester', '114-2'),
  rule('發言', { name: '認真發言', amount: 0 }),
  rule('遲交舊列', { kind: 'event', event: 'submission.late', name: '遲交扣分', amount: -5, category: null, disabled: true }),
  product,
]

async function setup(page, { reject = () => false, empty = false } = {}) {
  const origin = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(origin.hostname).toBe('127.0.0.1')
  let seq = 2
  let offline = false
  const requests = []
  const now = '2026-11-15T08:00:00Z'
  const fixture = [...DEMO_ROWS, ...empty ? [] : settingsRows]
  const address = (entity, key) => JSON.stringify([entity, key])
  const rows = new Map(fixture.map(row => [address(row.entity, row.key), row]))
  await page.context().route(origin.origin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: now, ...json } })
    if (path.endsWith('/read/classes')) return send({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const full = path.endsWith('/state')
      return send({ class_id: body.class_id, class_seq: seq, rows: [...rows.values()], legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    requests.push(...body.ops)
    if (offline) return route.abort()
    const receipts = body.ops.map(op => {
      const denied = reject(op)
      const receipt = {
        op_id: op.op_id, replayed: false, status: denied ? 'rejected' : 'committed',
        code: denied ? 'STALE_STATE' : 'OK', warning: null, warnings: [], changes: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: denied ? null : ++seq, committed_at: denied ? null : now,
      }
      if (denied) return receipt
      const [entity, verb] = op.type.split('.')
      const idField = entity === 'setting' ? 'key' : entity + '_id'
      const { [idField]: id, ...fields } = op.payload
      const key = { [idField]: id }
      const previous = rows.get(address(entity, key))
      const value = entity === 'setting' ? fields : verb === 'retire'
        ? { ...previous.value, disabled: true }
        : { ...(entity === 'rule' ? { event: null, icon: null, category: null } : { icon: null, description: null }),
          ...fields, disabled: false }
      const row = { entity, key, value, rev: (previous?.rev ?? 0) + 1, last_op_id: op.op_id }
      rows.set(address(entity, key), row)
      receipt.changes.push({ ...row, prev_rev: previous?.rev ?? 0, prev_value: previous?.value ?? null })
      return receipt
    })
    return send({ receipts, class_seq: seq })
  })
  await page.clock.setFixedTime(new Date(now))
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(async rows => {
    await window.__pptTest.demoClass.enter()
    await window.__pptTest.board.loadConfirmed({ rows, class_seq: 2, token: 'a'.repeat(64) })
    window.__pptTest.shell.navigate('work')
  }, fixture)
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  return { requests, offline: value => { offline = value } }
}

async function open(page) {
  await revealWorkFunctions(page)
  const entry = button(page, '村莊設定').first()
  await entry.click()
  const dialog = page.getByRole('dialog', { name: '村莊設定', exact: true })
  await expect(dialog.getByLabel('村莊名稱')).toBeVisible()
  return dialog
}

test.use({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })

test('貨幣設定的 1,280 積分換算標為範例', async ({ page }) => {
  await setup(page)
  const dialog = await open(page)
  await show(dialog, '貨幣設定')
  await expect(panel(dialog).getByText('範例：1,280 積分 ＝ 1 貓餅乾 2 小魚乾 80 積分', { exact: true })).toBeVisible()
})

for (const [width, height] of [[1180, 820], [390, 844]]) {
  test(`${width} 五頁文字、圖示、換算與焦點`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await setup(page)
    const dialog = await open(page)
    await expect(dialog.getByRole('tab', { name: '雲端同步' })).toHaveCount(1)
    await expect(dialog.getByRole('tab').nth(6)).toHaveText('雲端同步')
    for (const tab of ['行為規範', '商店設定', '貨幣設定', '自動化設定', '評語設定']) {
      await show(dialog, tab)
      await expect(panel(dialog)).toBeVisible()
      await expect(panel(dialog).locator('[placeholder]')).toHaveCount(0)
      await expect(panel(dialog)).not.toContainText(/座號|不寫姓名|只防誤觸|學生點收模式|Gemini API Key|改匯率不會|已經發生|超過就整次/)
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      const controls = await panel(dialog).getByRole('button').evaluateAll(elements =>
        elements.map(el => [el.offsetWidth, el.offsetHeight]))
      expect(controls.every(([w, h]) => w >= 44 && h >= 44)).toBe(true)
    }
    await show(dialog, '貨幣設定')
    await expect(panel(dialog)).toContainText('1,280 積分 ＝ 1 貓餅乾 2 小魚乾 80 積分')
    await panel(dialog).getByLabel('1 個等於幾積分').first().fill('120')
    await expect(panel(dialog)).toContainText('1 貓餅乾 ＝ 8 小魚乾 40 積分')
    const picker = button(panel(dialog), '換圖示').first()
    await picker.click()
    await expect(page.getByRole('dialog', { name: '選擇圖示' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toBeFocused()
  })
}

test('改名與刪類別只送 OP-43，明確重分類被拒只回退規則', async ({ page }) => {
  const { requests } = await setup(page, { reject: op => op.type === 'rule.save' })
  const dialog = await open(page)
  await show(dialog, '行為規範')
  await button(panel(dialog), '上課').click()
  const editor = page.getByRole('dialog', { name: '編輯類別' })
  await editor.getByLabel('類別名稱').fill('課堂')
  await button(editor, '確定').click()
  await expect(panel(dialog).getByRole('heading', { name: '未分類' })).toBeVisible()
  await save(dialog)
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).toMatchObject({ type: 'setting.set', expect: { rev: 1 }, payload: {
    key: 'ruleCategories', value: [{ id: '上課類別', name: '課堂' }, { id: '生活類別', name: '生活' }],
  } })
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
  await button(panel(dialog), '生活').click()
  await button(editor, '刪除類別').click()
  const confirmation = page.getByRole('alertdialog', { name: '刪除類別' })
  await button(confirmation, '刪除').click()
  await panel(dialog).getByLabel('分類').selectOption({ label: '課堂' })
  await save(dialog)
  await expect.poll(() => requests.length).toBe(3)
  expect(requests.slice(1)).toEqual([
    expect.objectContaining({ type: 'setting.set', expect: { rev: 2 }, payload: expect.objectContaining({ key: 'ruleCategories' }) }),
    expect.objectContaining({ type: 'rule.save', expect: { rev: 2 },
      payload: expect.objectContaining({ rule_id: '發言', amount: 0, category: '課堂' }) }),
  ])
  await expect(dialog.getByText('有設定變更沒送成')).toBeVisible()
  await expect(panel(dialog).getByLabel('分類')).toHaveValue('')
  await expect(button(panel(dialog), '生活')).toHaveCount(0)
  expect((await inspect(page)).rows.find(row => row.key.rule_id === '發言').value.category).toBe('上課')
})

test('舊商品保留小數與空庫存，可停用，修正後原編號重啟並保留初始庫存', async ({ page }) => {
  const { requests } = await setup(page)
  const dialog = await open(page)
  await show(dialog, '商店設定')
  await expect(panel(dialog).getByLabel('價格')).toHaveValue('1.5')
  await expect(panel(dialog).getByText('—', { exact: true })).toBeVisible()
  await panel(dialog).getByLabel('商品名稱').fill('舊品')
  await save(dialog)
  await expect(dialog.getByText(/請先修正這項商品|價格、庫存與初始庫存須為/)).toBeVisible()
  expect(requests).toHaveLength(0)
  await button(panel(dialog), '停用').click()
  await save(dialog)
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).toMatchObject({ type: 'product.retire', payload: { product_id: '舊商品' }, expect: { rev: 3 } })
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
  await button(panel(dialog), '重新啟用').click()
  await panel(dialog).getByLabel('價格').fill('2')
  await panel(dialog).getByLabel('庫存', { exact: true }).fill('0')
  await save(dialog)
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[1]).toMatchObject({
    type: 'product.save', expect: { rev: 4 }, payload: { product_id: '舊商品', price: 2, stock: 0, initial_stock: 20 },
  })
  await button(panel(dialog), '＋ 新增商品').click()
  await panel(dialog).getByLabel('商品名稱').last().fill('貼紙')
  await panel(dialog).getByLabel('價格').last().fill('0')
  await panel(dialog).getByLabel('庫存', { exact: true }).last().fill('7')
  await save(dialog)
  await expect.poll(() => requests.length).toBe(3)
  expect(requests[2]).toMatchObject({ type: 'product.save', expect: { rev: 0 }, payload: { stock: 7, initial_stock: 7 } })
})

test('五個事件固定，缺列須啟用，停用歷史用原編號，寬限與上限從預設改送', async ({ page }) => {
  const { requests } = await setup(page)
  const dialog = await open(page)
  await show(dialog, '自動化設定')
  const body = panel(dialog)
  const eventNames = ['每日任務完成獎勵', '遲交扣分', '缺交扣分', '訂正確認', '訂正逾期']
  for (const event of eventNames) await expect(body.getByLabel(event + '金額', { exact: true })).toBeVisible()
  await expect(body.getByLabel('訂正確認金額')).toHaveValue('')
  await expect(body.getByLabel('逾期寬限天數')).toHaveValue('1')
  await expect(body.getByLabel('每次最多人數')).toHaveValue('5')
  await button(body, '重新啟用').click()
  await body.getByLabel('訂正確認金額').fill('17')
  expect(requests).toHaveLength(0)
  const enable = button(body, '啟用').filter({ visible: true })
  for (const candidate of await enable.all()) {
    if (await candidate.isEnabled()) { await candidate.click(); break }
  }
  await body.getByLabel('逾期寬限天數').fill('0')
  await body.getByLabel('每次最多人數').fill('8')
  await save(dialog)
  await expect.poll(() => requests.length).toBe(4)
  expect(requests).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'rule.save', expect: { rev: 2 }, payload: expect.objectContaining({
      rule_id: '遲交舊列', event: 'submission.late', amount: -5,
    }) }),
    expect.objectContaining({ type: 'rule.save', expect: { rev: 0 }, payload: expect.objectContaining({ event: 'correction.confirmed', amount: 17 }) }),
    expect.objectContaining({ expect: { rev: 0 }, payload: { key: 'correctionOverdueGraceDays', value: 0 } }),
    expect.objectContaining({ expect: { rev: 0 }, payload: { key: 'agentLimits', value: {
      max_students_per_call: 8, max_students_per_10min: 10, max_points_per_tx: 200,
      max_points_per_student_per_day: 300, max_pending_held: 5,
    } } }),
  ]))
})

test('學期驗證先於儲存，明送空學期', async ({ page }) => {
  const { requests } = await setup(page)
  const dialog = await open(page)
  await show(dialog, '評語設定')
  const semester = panel(dialog).getByLabel('學期', { exact: true })
  await semester.fill('115-3')
  await save(dialog)
  await expect(dialog.getByText(/學期請輸入/)).toBeVisible()
  await semester.fill('')
  await save(dialog)
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).toMatchObject({ expect: { rev: 1 }, payload: { key: 'currentSemester', value: null } })
  expect(requests).toHaveLength(1)
})

test('離線重載沿用相同設定操作，取消未存草稿', async ({ page, context }) => {
  const { requests, offline } = await setup(page)
  await context.setOffline(true)
  offline(true)
  let dialog = await open(page)
  await show(dialog, '商店設定')
  await panel(dialog).getByLabel('商店名稱').fill('待送商店')
  await save(dialog)
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(1)
  const [pending] = (await inspect(page)).queue
  expect(pending).toMatchObject({ expect: { rev: 1 }, payload: { key: 'shopMeta', value: { name: '待送商店', icon: '🐱' } } })
  await panel(dialog).getByLabel('商店名稱').fill('未存商店')
  await context.route('**/*', async route => {
    const request = route.request()
    if (request.resourceType() === 'document' || /\/(assets|favicon)\//.test(request.url())) {
      return route.fulfill({ response: await route.fetch() })
    }
    return route.fallback()
  })
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  dialog = await open(page)
  await show(dialog, '商店設定')
  await expect(panel(dialog).getByLabel('商店名稱')).toHaveValue('待送商店')
  expect((await inspect(page)).queue).toMatchObject([{ op_id: pending.op_id, payload: pending.payload, expect: pending.expect }])
  offline(false)
  await context.setOffline(false)
  await expect.poll(async () => (await inspect(page)).queue.length, { timeout: 12000 }).toBe(0)
  expect(requests.at(-1)).toMatchObject({ op_id: pending.op_id, payload: pending.payload, expect: pending.expect })
})

test('示範入口讀得到五頁種子與職務預覽', async ({ page }) => {
  await page.goto('./?demo=1')
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell))
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  const dialog = await open(page)
  await show(dialog, '行為規範')
  await expect(button(panel(dialog), '上課')).toBeVisible()
  await show(dialog, '商店設定')
  await expect(panel(dialog).getByLabel('商品名稱').first()).not.toHaveValue('')
  for (const tab of ['貨幣設定', '自動化設定', '評語設定']) await show(dialog, tab)
  await show(dialog, '職務設定')
  const download = page.waitForEvent('download')
  await button(panel(dialog), '匯出').click()
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/)
  await button(panel(dialog), '發放薪資').click()
  await expect(page.getByRole('dialog', { name: '發放薪資' }).getByText('發放預覽', { exact: true })).toBeVisible()
})

test('缺列可新增類別與規則，類別被拒時已成立規則落到未分類', async ({ page }) => {
  const { requests } = await setup(page, { empty: true, reject: op => op.payload.key === 'ruleCategories' })
  const dialog = await open(page)
  await show(dialog, '行為規範')
  await expect(panel(dialog).getByText('尚無類別')).toBeVisible()
  await button(panel(dialog), '＋ 新增類別').click()
  const editor = page.getByRole('dialog', { name: '＋ 新增類別' })
  await editor.getByLabel('類別名稱').fill('課堂')
  await button(editor, '確定').click()
  await button(panel(dialog), '＋ 新增加分').first().click()
  await panel(dialog).getByLabel('規則名稱').fill('新規則')
  await panel(dialog).getByLabel('金額').fill('9')
  await save(dialog)
  await expect.poll(() => requests.length).toBe(2)
  expect(requests.map(op => [op.type, op.expect])).toEqual([
    ['setting.set', { rev: 0 }], ['rule.save', { rev: 0 }],
  ])
  await expect(dialog.getByText('有設定變更沒送成')).toBeVisible()
  await expect(panel(dialog).getByRole('heading', { name: '未分類' })).toBeVisible()
  await expect(panel(dialog).getByLabel('分類')).toHaveValue('')
  await expect(panel(dialog).getByLabel('規則名稱')).toHaveValue('新規則')
})

test('未建班可查五頁但不可存，切班關視窗', async ({ page }) => {
  await setup(page)
  const dialog = await open(page)
  await show(dialog, '評語設定')
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true, seenSeq: 2, appliedSeq: 2 }))
  await expect(dialog.getByText('這個班沒有建成，不能再記')).toBeVisible()
  await expect(button(dialog, '儲存設定')).toBeDisabled()
  await page.evaluate(scope => window.__pptTest.studentMode.selectClass({ ...scope, classId: '另一測試班' }), DEMO_SCOPE)
  await expect(dialog).toHaveCount(0)
})

for (const [state, reason] of [
  [{ notCreated: true }, '這個班沒有建成，不能再記'],
  [{ classSummaryRev: 8, classSummary: { status: 'archived' } }, '這個班已封存，不能再記'],
]) {
  test(`${reason}時保留已開的規則類別表單及刪除確認`, async ({ page }) => {
    const { requests } = await setup(page)
    const dialog = await open(page)
    await show(dialog, '行為規範')
    await button(panel(dialog), '上課').click()
    const editor = page.getByRole('dialog', { name: '編輯類別' })
    await editor.getByLabel('類別名稱').fill('測試分類01')
    await button(editor, '刪除類別').click()
    const confirm = page.getByRole('alertdialog', { name: '刪除類別' })
    await expect(button(confirm, '刪除')).toBeEnabled()
    await page.evaluate(value => window.__pptTest.studentMode.setClassState(value), state)
    await expect(confirm.getByRole('status')).toHaveText(reason)
    await expect(button(confirm, '刪除')).toBeDisabled()
    await page.keyboard.press('Enter')
    await button(confirm, '取消').click()
    await expect(editor.getByLabel('類別名稱')).toHaveValue('測試分類01')
    await expect(editor.getByLabel('類別名稱')).toBeDisabled()
    await expect(button(editor, '確定')).toBeDisabled()
    await expect(button(editor, '換圖示')).toBeDisabled()
    await button(editor, '取消').click()
    await expect(button(dialog, '儲存設定')).toBeDisabled()
    expect((await inspect(page)).queue).toEqual([])
    expect(requests).toEqual([])
  })
}
import { revealWorkFunctions } from './work-menu-fixture.js'
