import { expect, test } from '@playwright/test'

// 共用視窗：疊兩層、Esc 只關最上層、焦點歸還、視窗開著時頁面不捲動。
const READY = '.ppt-app[data-app-status="ready"]'

async function openEntry(page) {
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell))
  return pageErrors
}

test('疊兩層：Esc 只關第二層、焦點回到第一層裡開啟它的按鈕，再按一次才關第一層', async ({ page }) => {
  const pageErrors = await openEntry(page)
  const dialogs = page.locator('[role="dialog"]')
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(dialogs).toHaveCount(1)

  const opener = dialogs.first().getByRole('button', { name: '開第二層' })
  await opener.click()
  await expect(dialogs).toHaveCount(2)
  await expect(dialogs.last()).toContainText('測試第二層')
  expect(await page.evaluate(() => document.activeElement.closest('[role="dialog"]')?.textContent ?? ''))
    .toContain('測試第二層')

  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(1)
  await expect(dialogs.first()).toContainText('測試視窗')
  await expect(opener).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('視窗開著時頁面不捲動，關掉之後恢復', async ({ page }) => {
  await openEntry(page)
  const overflow = () => page.evaluate(() => getComputedStyle(document.body).overflow)
  const before = await overflow()
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  expect(await overflow()).toBe('hidden')
  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  expect(await overflow()).toBe(before)
})

test('關閉鈕不小於 44 見方，視窗裡的字不小於 12 像素', async ({ page }) => {
  await openEntry(page)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  const close = page.locator('[role="dialog"]').getByRole('button', { name: '關閉' })
  const box = await close.boundingBox()
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  const title = page.locator('[role="dialog"] h2')
  expect(parseFloat(await title.evaluate(element => getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12)
})

async function enterDemoClass(page) {
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('[data-sync-kind]')).toHaveCount(1)
}

function focusInDialog(page) {
  return page.evaluate(() => {
    const active = document.activeElement
    const label = active ? `${active.tagName}:${active.getAttribute('aria-label') ?? ''}:${active.textContent.trim().slice(0, 12)}` : ''
    return { inside: Boolean(active?.closest('[role="dialog"]')), label }
  })
}

for (const width of [1180, 390]) {
  test(`共用視窗（寬度 ${width}）：產品入口開「連線與待送」，Esc 與關閉鈕關掉後焦點都回到同步指示`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const pageErrors = await openEntry(page)
    await enterDemoClass(page)
    const indicator = page.locator('[data-sync-kind]')
    const dialogs = page.locator('[role="dialog"]')

    await indicator.click()
    await expect(dialogs).toHaveCount(1)
    await expect(dialogs.locator('h2')).toHaveText('連線與待送')
    expect((await focusInDialog(page)).inside).toBe(true)
    await page.keyboard.press('Escape')
    await expect(dialogs).toHaveCount(0)
    await expect(indicator).toBeFocused()

    await indicator.click()
    await expect(dialogs).toHaveCount(1)
    await dialogs.getByRole('button', { name: '關閉' }).click()
    await expect(dialogs).toHaveCount(0)
    await expect(indicator).toBeFocused()
    expect(pageErrors).toEqual([])
  })

  test(`共用視窗（寬度 ${width}）：測試視窗裡 Tab 與 Shift+Tab 只在視窗內循環，背景停用，關閉後焦點回到同步指示`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await openEntry(page)
    await enterDemoClass(page)
    const indicator = page.locator('[data-sync-kind]')
    const dialogs = page.locator('[role="dialog"]')
    await indicator.focus()
    await expect(indicator).toBeFocused()
    await page.evaluate(() => window.__pptTest.shell.openTestDialog())
    await expect(dialogs).toHaveCount(1)
    expect((await focusInDialog(page)).inside).toBe(true)

    for (const key of ['Tab', 'Shift+Tab']) {
      const seen = new Set()
      for (let press = 1; press <= 12; press++) {
        await page.keyboard.press(key)
        const focus = await focusInDialog(page)
        expect(focus.inside, `${key} 第 ${press} 次落在 ${focus.label}`).toBe(true)
        seen.add(focus.label)
      }
      expect(seen.size, `${key} 走過的控制項`).toBeGreaterThanOrEqual(3)
    }

    await indicator.evaluate(element => element.focus())
    expect((await focusInDialog(page)).inside).toBe(true)
    await indicator.dispatchEvent('click')
    await page.waitForTimeout(100)
    await expect(dialogs).toHaveCount(1)

    await page.keyboard.press('Escape')
    await expect(dialogs).toHaveCount(0)
    await expect(indicator).toBeFocused()
  })
}

const FUNCTION_CODES = [
  ['tasks', '任務總覽'], ['history', '村莊歷史'], ['shop', '橘喵商店'], ['wealth', '財富榜'], ['tools', '課堂法寶'],
  ['seating', '座位表'], ['squads', '小隊管理'], ['comments', '評語助手'], ['settings', '村莊設定'],
]

test('九個功能代號各開一次：視窗標題等於功能名稱，關閉後焦點回到原入口', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await enterDemoClass(page)
  const indicator = page.locator('[data-sync-kind]')
  const dialogs = page.locator('[role="dialog"]')
  for (const [index, [code, name]] of FUNCTION_CODES.entries()) {
    await indicator.focus()
    await page.evaluate(value => window.__pptTest.shell.openFunction(value), code)
    await expect(dialogs).toHaveCount(1)
    await expect(dialogs.locator('h2')).toHaveText(name)
    if (index % 2 === 0) await page.keyboard.press('Escape')
    else await dialogs.getByRole('button', { name: '關閉' }).click()
    await expect(dialogs).toHaveCount(0)
    await expect(indicator, name).toBeFocused()
  }
  expect(pageErrors).toEqual([])
})

test('「進入小鎮」切到工作畫面，「返回列表」離開目前班級', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await page.evaluate(() => window.__pptTest.shell.openFunction('enter-town'))
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
  await expect(page.locator('[data-page]')).toHaveCount(0)
  await expect(page.locator('[data-sync-kind]')).toHaveCount(0)
})

const TEST_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="teal"/></svg>'

test('共用小圖示：圖片被攔下時格子寬高不變、沒有破圖、旁邊的文字還在', async ({ page }) => {
  await page.route('**/test-icon-*.svg', route => (route.request().url().includes('blocked')
    ? route.abort()
    : route.fulfill({ contentType: 'image/svg+xml', body: TEST_ICON })))
  await openEntry(page)
  const dialogs = page.locator('[role="dialog"]')
  const cell = dialogs.locator('.ppt-icon')

  // 對照組：圖載得到時看得到圖，格子 24 見方。
  await page.evaluate(() => window.__pptTest.shell.openTestDialog({ iconSrc: '/test-icon-ok.svg' }))
  await expect(cell.locator('img')).toBeVisible()
  await expect.poll(() => cell.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
  const loaded = await cell.boundingBox()
  expect([loaded.width, loaded.height]).toEqual([24, 24])
  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)

  await page.evaluate(() => window.__pptTest.shell.openTestDialog({ iconSrc: '/test-icon-blocked.svg' }))
  await expect(dialogs).toHaveCount(1)
  await expect(cell.locator('img')).toHaveCount(0)
  const blocked = await cell.boundingBox()
  expect([blocked.width, blocked.height]).toEqual([loaded.width, loaded.height])
  await expect(dialogs.getByText('測試圖示文字')).toBeVisible()
  const brokenImages = await page.evaluate(() => [...document.images]
    .filter(image => image.complete && image.naturalWidth === 0 && image.getClientRects().length > 0).length)
  expect(brokenImages).toBe(0)
})
