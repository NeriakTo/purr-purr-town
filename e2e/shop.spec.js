import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { deliveryDetails } from './delivery-fixture.js'
import { button, compact, DEMO_SCOPE, enter, FIRST, itemButton, NOW, openCard, passport, queue, revealBackpack,
  SECOND, SIZE, student, tab } from './passport-fixture.js'
import { saveTestPin } from './pin-fixture.js'
import { funds, good, LONG, NAME, PRODUCT, shopServer } from './shop-fixture.js'

const title = '橘喵商店'
const confirm = '確認購買'
const token = 'a'.repeat(64)
const origin = process.env.PPT_BACKEND_ORIGIN
const screenshots = process.env.PPT_SHOP_SCREENSHOTS
const shop = page => page.getByRole('dialog', { name: title, exact: true })
const cards = page => shop(page).locator('.ppt-shop__catalog button')
const roster = page => shop(page).locator('.ppt-shop__roster button')
const card = (page, name = NAME) => cards(page).filter({ hasText: name })
const buyer = (page, name = '測試01') => roster(page).filter({ hasText: name })
const purchaseButton = page => button(compact(page), confirm)
const pendingText = NAME + '：結果確認中'
const workEntry = page => button(page.locator('.ppt-work-topbar'), title)
const exact = (root, text) => root.getByText(text, { exact: true })
const closeShop = page => button(shop(page), '關閉').click()
const closeBox = page => button(compact(page), '關掉').click()
const checkKeys = page => page.evaluate(() => window.__pptTest.mapPage.dialogKeys())
const apiReads = server => server.reads.length

test.use({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })

async function start(page, context, options) {
  const server = await shopServer(context, origin, options)
  await enter(page, { rows: server.initial, token, effects: [], operations: [] })
  return server
}

async function open(page, entry = workEntry(page)) {
  await entry.click()
  await expect(shop(page).locator('.ppt-shop')).toBeVisible({ timeout: 2500 })
  return shop(page)
}

async function choose(page, studentName = '測試01') {
  await buyer(page, studentName).click()
  await expect(buyer(page, studentName)).toHaveAttribute('aria-pressed', 'true')
}

async function ask(page) {
  await card(page).click()
  await expect(purchaseButton(page)).toBeEnabled()
}

async function resume(page) {
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await expect(workEntry(page)).toBeVisible()
}

async function shot(page, state) {
  const metrics = await page.locator('[data-ppt-dialog]').last().evaluate(panel => {
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden'
    const controls = [...panel.querySelectorAll('button')].filter(visible)
    const text = [...panel.querySelectorAll('*')].filter(element => visible(element) &&
      [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()))
    const mainPanel = document.querySelector('[role="dialog"]')
    const scrollAreas = [panel, panel.querySelector('.ppt-dialog__body'), mainPanel,
      ...mainPanel.querySelectorAll('.ppt-shop__roster, .ppt-shop__catalog'), document.documentElement].filter(Boolean)
    return {
      width: Math.min(...controls.map(node => node.getBoundingClientRect().width)),
      height: Math.min(...controls.map(node => node.getBoundingClientRect().height)),
      fontSize: Math.min(...text.map(node => parseFloat(getComputedStyle(node).fontSize))),
      overflow: Math.max(...scrollAreas.map(node => node.scrollWidth - node.clientWidth)),
    }
  })
  expect(metrics.width).toBeGreaterThanOrEqual(44)
  expect(metrics.height).toBeGreaterThanOrEqual(44)
  expect(metrics.fontSize).toBeGreaterThanOrEqual(12)
  expect(metrics.overflow).toBe(0)
  if (!screenshots) return
  await mkdir(screenshots, { recursive: true })
  const stem = join(screenshots, page.viewportSize().width + '-' + state)
  await page.screenshot({ path: stem + '.png', animations: 'disabled' })
  await writeFile(stem + '.json', JSON.stringify(metrics) + '\n')
}

function noExtraRequests(server) {
  expect(server.requests.filter(path => !path.startsWith('/api/v2/read/') && path !== '/api/v2/ops')).toEqual([])
  expect(server.requests).not.toContain('/api/v2/ops/lookup')
}

async function afterNetwork(page, server) {
  const before = apiReads(server)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => apiReads(server)).toBeGreaterThan(before)
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test('B1 ' + width + ' 三入口、固定視窗、選人、在售目錄、頭像及捲動', async ({ page, context }) => {
    await page.setViewportSize({ width, height })
    await start(page, context)
    const dialog = await open(page)
    await expect(dialog).toHaveClass(/ppt-dialog--l/)
    expect(await checkKeys(page)).toEqual(['function:shop'])
    await expect(exact(dialog, '測試商店')).toBeVisible()
    await expect(exact(dialog, '🧺')).toBeVisible()
    await expect(exact(dialog, '選擇村民')).toHaveCount(1)
    await expect(card(page)).toBeDisabled()
    await expect(roster(page)).toHaveCount(23)
    await expect(buyer(page, '測試03')).toHaveCount(0)
    await expect(buyer(page, '測試04')).toHaveCount(0)
    await choose(page, '測試02')
    await expect(card(page)).toContainText('餘額不足')
    await expect(card(page)).toBeDisabled()
    await expect(card(page, '測試商品02')).toContainText('售完')
    await expect(card(page, '測試商品02')).toBeDisabled()
    await choose(page)
    await expect(card(page)).toBeEnabled()
    await expect(dialog.locator('.ppt-shop__buyer')).toContainText('餘額：300測試點')
    for (const avatar of [buyer(page).locator('.ppt-avatar'), dialog.locator('.ppt-shop__buyer .ppt-avatar')]) {
      expect(await avatar.boundingBox()).toMatchObject({ width: 40, height: 40 })
    }
    await shot(page, '平常')
    await roster(page).last().click()
    await expect(roster(page).last()).toHaveAttribute('aria-pressed', 'true')
    await cards(page).last().scrollIntoViewIfNeeded()
    await expect(cards(page).last()).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(workEntry(page)).toBeFocused()
    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    const list = button(page.locator('.ppt-map-list'), title)
    await open(page, list)
    await expect(buyer(page)).toHaveAttribute('aria-pressed', 'false')
    await closeShop(page)
    await expect(list).toBeFocused()
    if (width !== 390) {
      const building = page.locator('.ppt-map-area [data-ppt-function="shop"]')
      await open(page, building)
      expect(await checkKeys(page)).toEqual(['function:shop'])
      await page.keyboard.press('Escape')
      await expect(building).toBeFocused()
    }
  })

  test('B2/B3 ' + width + ' 確認焦點、首次等待無預估、成立與原交易', async ({ page, context }) => {
    await page.setViewportSize({ width, height })
    const server = await start(page, context)
    await open(page)
    await choose(page)
    await ask(page)
    await expect(button(compact(page), '取消')).toBeFocused()
    for (const key of ['Shift+Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key)
      expect(await compact(page).evaluate(node => node.contains(document.activeElement))).toBe(true)
    }
    await expect(page.locator('.ppt-dialog-backdrop').first()).toHaveAttribute('inert', '')
    await expect(compact(page)).toContainText('測試01 購買「' + NAME + '」')
    await expect(exact(compact(page), LONG)).toBeVisible()
    await expect(compact(page)).toContainText('花費 2測試魚')
    await expect(compact(page)).toContainText('（100測試點）')
    await expect(compact(page)).not.toContainText(/收到完成才算買到|把東西交給學生/)
    await shot(page, '確認購買')
    await page.keyboard.press('Escape')
    await expect(card(page)).toBeFocused()
    await ask(page)
    await button(compact(page), '取消').click()
    await expect(card(page)).toBeFocused()
    expect((await queue(page)).pending).toEqual([])
    await ask(page)
    server.hold()
    await purchaseButton(page).evaluate(node => { node.click(); node.click() })
    await expect.poll(() => server.submitted.length).toBe(1)
    const [op] = server.submitted
    expect(op.payload).toEqual({ student_id: FIRST, product_id: PRODUCT, item_id: expect.any(String), expect_price_points: 100 })
    await expect(exact(compact(page), '處理中，等伺服器回覆')).toBeVisible()
    await expect(compact(page)).not.toContainText(/已買到|還沒買到/)
    await expect(shop(page).locator('.ppt-shop__buyer')).toContainText('300測試點')
    await expect(card(page)).toContainText('剩餘 4')
    expect(await queue(page)).toMatchObject({ pending: [{ op_id: op.op_id, status: 'sending' }] })
    expect(server.ledger).toEqual([])
    expect(await compact(page).evaluate(node => node.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await page.locator('.ppt-dialog-backdrop').last().click({ position: { x: 3, y: 3 } })
    await expect(compact(page)).toBeVisible()
    if (width !== 1440) await shot(page, '處理中')
    server.release()
    await expect(exact(compact(page), '已買到：' + NAME + '放進測試01的背包')).toBeVisible()
    await expect(exact(compact(page), '餘額 300變成200測試點')).toBeVisible()
    await expect(card(page)).toContainText('剩餘 3')
    if (width !== 1440) await shot(page, '完成')
    await closeBox(page)
    await expect(card(page)).toBeFocused()
    await closeShop(page)
    await openCard(page)
    await revealBackpack(page)
    await expect(itemButton(page, op.payload.item_id)).toContainText(NAME)
    await expect(itemButton(page, 'test-same-name')).toBeVisible()
    await expect(itemButton(page, 'test-other')).toHaveCount(0)
    await tab(page, '存摺與操作').click()
    await expect(passport(page).locator('[data-transaction-id="test-transaction-2"]')).toContainText(/[-−]100/)
    await page.keyboard.press('Escape')
    await button(page.locator('.ppt-work-topbar'), '財富榜').click()
    const wealth = page.getByRole('dialog', { name: '財富榜' })
    const wealthRow = wealth.getByRole('row').filter({ hasText: '測試01' })
    await expect(wealthRow.getByRole('cell').nth(1)).toHaveText('200')
    await expect(wealthRow.getByRole('cell').nth(2)).toHaveText('0')
    expect(server.receipt(op.op_id).changes.find(change => change.entity === 'account').value.total_earned).toBe(350)
    expect(server.ledger).toHaveLength(1)
    expect(server.submitted).toHaveLength(1)
    noExtraRequests(server)
  })
}

for (const width of [1180, 390]) {
  test('B11 ' + width + ' 空店、離線、沒有建成各只顯示所需文案', async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
    const server = await start(page, context, { empty: true })
    await open(page)
    await choose(page)
    await expect(exact(shop(page), '商店空空如也')).toBeVisible()
    await expect(shop(page)).not.toContainText('請在村莊設定')
    await shot(page, '商店空')
    await closeShop(page)
    const reads = apiReads(server)
    server.foreign(good)
    await afterNetwork(page, server)
    expect(apiReads(server)).toBeGreaterThan(reads)
    await open(page)
    await choose(page)
    await expect(card(page)).toBeEnabled()
    await context.setOffline(true)
    await expect(exact(shop(page), '離線中，現在不能買')).toBeVisible()
    await expect(exact(shop(page), '連線確認後才能購買')).toHaveCount(0)
    await expect(card(page)).toBeDisabled()
    await choose(page, '測試02')
    await shot(page, '離線')
    await page.evaluate(() => window.__pptTest.passport.lock())
    await expect(exact(shop(page), '這個班沒有建成，不能再記')).toBeVisible()
    await expect(exact(shop(page), '離線中，現在不能買')).toHaveCount(0)
    await expect(card(page)).toBeDisabled()
    await choose(page)
    await shot(page, '沒有建成')
    expect(server.submitted).toEqual([])
  })
}

const generic = '沒有買成：商品價格已變更'
const refusals = [
  ['B4', 'OUT_OF_STOCK', '沒有買成：這個商品剛好賣完了', '商品已售完', { stock: 0 }],
  ['B5', 'PRICE_CHANGED', generic, '商品價格已變更', { price: 3 }],
  ['B6', 'INSUFFICIENT_BALANCE', '沒有買成：點數不足', '點數不足', null],
  ['B7', 'ENTITY_INACTIVE', '沒有買成：商品或村民已停用', '這筆資料已停用', { disabled: true }],
  ['B7', 'ENTITY_INACTIVE', '沒有買成：商品或村民已停用', '這筆資料已停用', null],
]
for (const [index, [id, code, message, detail, patch]] of refusals.entries()) {
  for (const width of index < 2 ? [1180, 390] : [1180]) {
    test(id + ' ' + width + ' ' + code + (index === 4 ? ' 村民' : ' 商品') + '：拒收、確認後重讀、共用異常', async ({ page, context }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
      const server = await start(page, context)
      await open(page)
      await choose(page)
      await ask(page)
      server.hold()
      server.reject(code)
      await purchaseButton(page).click()
      await expect.poll(() => server.submitted.length).toBe(1)
      server.holdRead()
      server.release()
      await expect(exact(compact(page), message)).toBeVisible()
      await expect(exact(compact(page), '點數沒有扣')).toBeVisible()
      await expect(card(page)).toContainText('剩餘 4')
      expect(server.ledger).toEqual([])
      if (index === 0 && width === 1180) await shot(page, '失敗售完')
      if (patch) server.foreign({ ...good, rev: 2, value: { ...good.value, ...patch } })
      if (index === 2) server.foreign(funds(FIRST, 30, 3))
      if (index === 4) server.foreign(student(1, { enrollment_status: 'transferred' }, 3))
      server.releaseRead()
      if (index === 0) {
        await expect(card(page)).toContainText('售完')
        await expect(card(page)).toContainText('剩餘 0')
      }
      if (index === 1) {
        await expect(exact(compact(page), '沒有買成：價格剛改成3測試魚')).toBeVisible()
        await expect(card(page)).toContainText('3測試魚')
        await shot(page, '失敗價格')
      }
      if (index === 2) await expect(card(page)).toContainText('餘額不足')
      if (index === 3) await expect(card(page)).toHaveCount(0)
      if (index === 4) await expect(buyer(page)).toHaveCount(0)
      const [op] = server.submitted
      const attention = () => queue(page).then(value => value.attention)
      expect(await attention()).toMatchObject([{ op_id: op.op_id, code }])
      await closeBox(page)
      if (index !== 1) await expect(button(shop(page), '關閉')).toBeFocused()
      if (index === 1) await expect(card(page)).toBeFocused()
      await closeShop(page)
      await deliveryDetails(page).click()
      const info = page.getByRole('dialog').last()
      await expect(info).toContainText('測試01')
      await expect(info).toContainText('購買商品')
      await expect(info).toContainText(detail)
      await button(info, '知道了').click()
      expect(await attention()).toMatchObject([{ op_id: op.op_id, code }])
      if (index === 1) {
        await open(page)
        await choose(page)
        await ask(page)
        await purchaseButton(page).click()
        await expect.poll(() => server.submitted.length).toBe(2)
        expect(server.submitted[1].op_id).not.toBe(op.op_id)
        expect(server.submitted[1].payload.expect_price_points).toBe(150)
        await expect(compact(page)).toContainText('已買到')
      }
      noExtraRequests(server)
    })
  }
}

test('B5 本機比價失敗不入列，老師重新選購才確認新價格', async ({ page, context }) => {
  const server = await start(page, context)
  await open(page)
  await choose(page)
  await ask(page)
  server.foreign({ ...good, rev: 2, value: { ...good.value, price: 3 } })
  await purchaseButton(page).click()
  await expect(exact(compact(page), '價格已變更，請重新選擇商品')).toBeVisible()
  expect((await queue(page)).pending).toEqual([])
  expect(server.submitted).toEqual([])
  await closeBox(page)
  await ask(page)
  await expect(compact(page)).toContainText('花費 3測試魚')
  noExtraRequests(server)
})

for (const [width, height] of SIZE.slice(0, 3)) {
  test('B8 ' + width + ' 遺失回應、跨頁接手、重開重載、同編號結清', async ({ page, context }) => {
    await page.setViewportSize({ width, height })
    const server = await start(page, context)
    await open(page)
    await choose(page)
    await ask(page)
    if (width === 390) server.reject('OUT_OF_STOCK')
    server.hold()
    server.loseReply()
    await purchaseButton(page).click()
    await expect.poll(() => server.submitted.length).toBe(1)
    const [first] = server.submitted
    const peer = await context.newPage()
    await peer.setViewportSize({ width, height })
    await peer.clock.setFixedTime(new Date(NOW))
    await resume(peer)
    await open(peer)
    await expect(exact(shop(peer), pendingText)).toBeVisible()
    expect((await queue(peer)).pending).toMatchObject([{ op_id: first.op_id, status: 'sending' }])
    server.release()
    await expect(exact(compact(page), '結果確認中')).toBeVisible()
    await expect(exact(compact(page), '還不知道有沒有買成，點數與庫存先不動')).toBeVisible()
    await expect(exact(shop(page), pendingText)).toBeVisible()
    await expect(shop(page).locator('.ppt-shop__buyer')).toContainText('300測試點')
    await expect(card(page)).toContainText('剩餘 4')
    await shot(page, '結果確認中')
    const persisted = (await queue(page)).pending[0]
    expect(persisted.op_id).toBe(first.op_id)
    await closeBox(page)
    await closeShop(page)
    await open(page)
    await expect(exact(shop(page), pendingText)).toBeVisible()
    await choose(page, '測試02')
    await expect(buyer(page, '測試02')).not.toContainText('結果確認中')
    await choose(page)
    await resume(page)
    await open(page)
    await expect(exact(shop(page), pendingText)).toBeVisible()
    expect((await queue(page)).pending[0].payload).toEqual(first.payload)
    await expect(shop(page)).not.toContainText(/放棄|已買到/)
    server.connect(true)
    await peer.close()
    await page.clock.setFixedTime(new Date(Math.max(persisted.nextAttemptAt ?? 0, Date.parse(NOW) + 30000)))
    await afterNetwork(page, server)
    await expect.poll(() => server.submitted.length, { timeout: 15000 }).toBeGreaterThan(1)
    expect(server.submitted.every(op => JSON.stringify(op) === JSON.stringify(first))).toBe(true)
    await expect.poll(async () => (await queue(page)).pending).toEqual([])
    await expect(exact(shop(page), pendingText)).toHaveCount(0)
    if (width === 390) {
      expect((await queue(page)).attention).toMatchObject([{ op_id: first.op_id, code: 'OUT_OF_STOCK' }])
      await expect(card(page)).toContainText('剩餘 4')
    } else {
      await expect(card(page)).toContainText('剩餘 3')
      expect(server.ledger).toHaveLength(1)
    }
    noExtraRequests(server)
  })
}

test('B8 短鎖只拒同時建立，未結清仍可另買，離班後原收據不串班', async ({ page, context }) => {
  const server = await start(page, context)
  const peer = await context.newPage()
  await peer.clock.setFixedTime(new Date(NOW))
  await resume(peer)
  for (const target of [page, peer]) {
    await open(target)
    await choose(target)
    await ask(target)
  }
  await page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks)
    navigator.locks.request = (name, options, callback) => request(name, options, async lock => {
      if (lock && options.ifAvailable && name.includes('passport')) {
        await new Promise(resolve => { window.releaseShopLock = resolve })
      }
      return callback(lock)
    })
  })
  await purchaseButton(page).click()
  await page.waitForFunction(() => Boolean(window.releaseShopLock))
  await purchaseButton(peer).click()
  await expect(exact(compact(peer), '沒有買成')).toBeVisible()
  expect(server.submitted).toEqual([])
  server.hold()
  await page.evaluate(() => window.releaseShopLock())
  await expect.poll(() => server.submitted.length).toBe(1)
  await closeBox(peer)
  await ask(peer)
  await purchaseButton(peer).click()
  await expect.poll(async () => (await queue(peer)).pending.length).toBe(2)
  const ids = (await queue(peer)).pending.map(op => op.op_id)
  expect(new Set(ids).size).toBe(2)
  const other = { ...DEMO_SCOPE, classId: 'test-other-class' }
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), other)
  await expect(shop(page)).toHaveCount(0)
  await expect(compact(page)).toHaveCount(0)
  server.release()
  await expect.poll(async () => (await queue(peer)).pending).toEqual([])
  await open(page)
  await expect(exact(shop(page), '商店空空如也')).toBeVisible()
  await expect(shop(page)).not.toContainText(/已買到|結果確認中/)
  noExtraRequests(server)
})

test('B9 線上檢查不成立、開框失聯及班級未建成皆保持零入列', async ({ page, context }) => {
  const server = await start(page, context)
  await open(page)
  await choose(page)
  await ask(page)
  await context.setOffline(true)
  await expect(purchaseButton(page)).toBeDisabled()
  await expect(exact(compact(page), '離線中，現在不能買')).toBeVisible()
  await page.keyboard.press('Escape')
  await context.setOffline(false)
  await afterNetwork(page, server)
  await ask(page)
  server.connect(false)
  const before = apiReads(server)
  await purchaseButton(page).click()
  await expect.poll(() => apiReads(server)).toBeGreaterThan(before)
  await expect(exact(compact(page), '連線確認後才能購買')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card(page)).toBeDisabled()
  server.connect(true)
  await afterNetwork(page, server)
  await ask(page)
  await page.evaluate(() => window.__pptTest.passport.lock())
  await expect(purchaseButton(page)).toBeDisabled()
  await expect(exact(compact(page), '這個班沒有建成，不能再記')).toBeVisible()
  expect((await queue(page)).pending).toEqual([])
  expect(server.submitted).toEqual([])
  await page.evaluate(() => window.__pptTest.board.enterScope(null))
  await expect(shop(page)).toHaveCount(0)
  await expect(compact(page)).toHaveCount(0)
})

test('B9 已鎖 PIN 可購買，原班關窗後未送草稿清除', async ({ page, context }) => {
  const server = await start(page, context)
  await saveTestPin(page)
  await button(page.locator('.ppt-work-topbar'), '鎖上').click()
  await expect(exact(page.locator('.ppt-work-topbar'), '已鎖上')).toBeVisible()
  await open(page)
  await choose(page)
  await ask(page)
  await purchaseButton(page).click()
  await expect(compact(page)).toContainText('已買到')
  expect(server.submitted).toHaveLength(1)
  await closeBox(page)
  await ask(page)
  await page.evaluate(() => window.__pptTest.board.enterScope(null))
  await expect(compact(page)).toHaveCount(0)
  await expect(shop(page)).toHaveCount(0)
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await open(page)
  await expect(buyer(page)).toHaveAttribute('aria-pressed', 'false')
  await choose(page)
  await ask(page)
  await page.evaluate(() => window.__pptTest.bell.signOut())
  await expect(compact(page)).toHaveCount(0)
  await expect(shop(page)).toHaveCount(0)
  expect(server.submitted).toHaveLength(1)
})

test('B10 正式設定停用重啟、跨頁確認列、原道具與成交價退回', async ({ page, context }) => {
  const server = await start(page, context, { seed: [{ ...good, value: { ...good.value, description: '測試商品說明' } }] })
  const peer = await context.newPage()
  await peer.clock.setFixedTime(new Date(NOW))
  await resume(peer)
  await open(peer)
  await choose(peer)
  await open(page)
  await choose(page)
  await ask(page)
  server.hold()
  await purchaseButton(page).click()
  await expect.poll(() => server.submitted.length).toBe(1)
  const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
  const panel = settings.getByRole('tabpanel', { name: '商店設定' })
  await expect(peer.getByRole('dialog', { name: title })).toBeVisible()
  await closeShop(peer)
  await button(peer.locator('.ppt-work-topbar'), '村莊設定').click()
  const peerSettings = peer.getByRole('dialog', { name: '村莊設定', exact: true })
  await peerSettings.getByRole('tab', { name: '商店設定' }).click()
  await expect(peerSettings.getByLabel('庫存', { exact: true }).first()).toBeDisabled()
  await expect(peerSettings).toContainText('庫存有待送的異動，請等資料更新再儲存')
  await button(peerSettings, '關閉').click()
  await open(peer)
  await choose(peer)
  server.release()
  await expect(compact(page)).toContainText('已買到')
  const [purchase] = server.submitted
  await closeBox(page)
  await closeShop(page)
  await button(page.locator('.ppt-work-topbar'), '村莊設定').click()
  await settings.getByRole('tab', { name: '商店設定' }).click()
  await panel.getByLabel('商品名稱').first().fill('測試商品新版')
  await panel.getByLabel('價格').first().fill('3')
  await panel.getByLabel('庫存', { exact: true }).first().fill('7')
  await button(settings, '儲存設定').click()
  await expect.poll(() => server.product().value.price).toBe(3)
  await afterNetwork(peer, server)
  await expect(card(peer, '測試商品新版')).toContainText('剩餘 7')
  await expect(card(peer, '測試商品新版')).toContainText('3測試魚')
  await button(panel, '停用').first().click()
  await button(settings, '儲存設定').click()
  await expect.poll(() => server.product().value.disabled).toBe(true)
  await afterNetwork(peer, server)
  await expect(card(peer, '測試商品新版')).toHaveCount(0)
  await button(panel, '重新啟用').click()
  await button(settings, '儲存設定').click()
  await expect.poll(() => server.product().value.disabled).toBe(false)
  await expect.poll(async () => (await queue(page)).pending).toEqual([])
  await button(settings, '關閉').click()
  await open(page)
  await choose(page)
  await expect(card(page, '測試商品新版')).toContainText('剩餘 7')
  await closeShop(page)
  await openCard(page)
  await revealBackpack(page)
  await expect(itemButton(page, purchase.payload.item_id)).toContainText(NAME)
  await tab(page, '存摺與操作').click()
  const original = passport(page).locator('[data-transaction-id="test-transaction-2"]')
  await expect(original).toContainText(/[-−]100/)
  await button(original, '退貨').click()
  await expect(original).toContainText('已退回')
  expect(server.submitted.at(-1)).toMatchObject({ type: 'op.undo', payload: { target_op_id: purchase.op_id } })
  expect(server.ledger.at(-1)).toMatchObject({ amount: 100, student_id: FIRST })
  await page.keyboard.press('Escape')
  await open(page)
  await choose(page)
  await expect(card(page, '測試商品新版')).toContainText('剩餘 8')
  await expect(shop(page).locator('.ppt-shop__buyer')).toContainText('300測試點')
  await ask(page)
  await purchaseButton(page).click()
  await expect(compact(page)).toContainText('已買到')
  const used = server.submitted.at(-1)
  const usedTransaction = server.ledger.at(-1).transaction_id
  await closeBox(page)
  await closeShop(page)
  await openCard(page)
  await revealBackpack(page)
  await itemButton(page, used.payload.item_id).click()
  await button(compact(page), '核銷').click()
  await expect(compact(page)).toContainText('已核銷')
  await closeBox(page)
  await tab(page, '存摺與操作').click()
  const usedRow = passport(page).locator('[data-transaction-id="' + usedTransaction + '"]')
  await expect(button(usedRow, '退貨')).toHaveCount(0)
  noExtraRequests(server)
})

test('B11 預設示範只能瀏覽兩項在售商品與 25 位村民，沒有操作教學', async ({ page }) => {
  await page.goto('./?demo=1')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(async () => {
    await window.__pptTest.demoClass.enter()
    window.__pptTest.shell.navigate('work')
  })
  await open(page)
  await expect(exact(shop(page), title)).toHaveCount(1)
  await expect(roster(page)).toHaveCount(25)
  await expect(cards(page)).toHaveCount(2)
  await choose(page)
  for (const item of await cards(page).all()) await expect(item).toBeDisabled()
  await expect(exact(shop(page), '連線確認後才能購買')).toHaveCount(1)
  await expect(shop(page)).not.toContainText(/選擇村民後購買商品|請先在左側|座號|請在村莊設定|橘貓商店/)
  expect((await queue(page)).pending).toEqual([])
})
