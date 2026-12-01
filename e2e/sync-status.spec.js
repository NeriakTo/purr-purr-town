import { expect, test } from '@playwright/test'

// 頁首與異常橫幅：驗證七種來源狀態、實際顯示規則及按鈕和文字尺寸。
// 狀態一律經測試入口帶入：建立待送、需要處理、暫停、登入到期，離線與卡住用注入值。
const READY = '.ppt-app[data-app-status="ready"]'
const DAY_MS = 24 * 60 * 60 * 1000

async function openEntry(page) {
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell && window.__pptTest?.demoClass))
  return pageErrors
}

async function enterDemoClass(page) {
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
}

const demo = (page, action, ...args) => page.evaluate(([name, values]) => window.__pptTest.demoClass[name](...values), [action, args])
const inject = (page, patch) => page.evaluate(values => window.__pptTest.shell.setSyncInputs(values), patch)
const indicator = page => page.locator('[data-sync-kind]')
const banners = page => page.locator('[data-banner]')

test('假資料班級保留班名，已同步和線上待送都能開面板', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await enterDemoClass(page)
  for (const name of ['已同步', '待送 2']) {
    if (name !== '已同步') await demo(page, 'createPending', 2)
    await expect(indicator(page)).toHaveAccessibleName(name)
    await indicator(page).click()
    await expect(page.getByRole('dialog', { name: '連線與待送' })).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(indicator(page)).toBeFocused()
  }
  await expect(banners(page)).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

const INDICATOR_CASES = [
  { name: '已同步', kind: 'ok', text: '已同步', setup: async () => {} },
  { name: '待送', kind: 'q', text: '待送 2', setup: page => demo(page, 'createPending', 2) },
  { name: '需要處理', kind: 'issue', text: '要處理 3', banner: 'issue', setup: page => demo(page, 'createNeedsAttention', 3) },
  {
    name: '同步暫停', kind: 'pause', text: '同步暫停', banner: 'pause', detail: '後面 2 筆在等',
    setup: async page => { await demo(page, 'createPending', 3); await demo(page, 'pauseOnePending'); await inject(page, { wait: 2 }) },
  },
  {
    name: '登入已到期', kind: 'login', text: '請登入', banner: 'login',
    setup: async page => { await demo(page, 'createPending', 2); await demo(page, 'expireLogin') },
  },
  {
    name: '離線', kind: 'offline', text: '離線', banner: 'offline', detail: '待送 2 筆',
    setup: async page => { await demo(page, 'createPending', 2); await inject(page, { offline: true }) },
  },
  {
    name: '卡住', kind: 'stuck', text: '卡住 1',
    setup: async page => { await demo(page, 'createPending', 3); await inject(page, { stuck: 1, wait: 2 }) },
  },
]

for (const { name, kind, text, banner, detail, setup } of INDICATOR_CASES) {
  test(`頁首與橫幅：${name}，頁首顯示對應狀態與至多一條橫幅`, async ({ page }) => {
    await openEntry(page)
    await enterDemoClass(page)
    await setup(page)
    await expect(indicator(page)).toHaveCount(1)
    await expect(indicator(page)).toHaveAttribute('data-sync-kind', kind)
    await expect(indicator(page)).toHaveAccessibleName(text)
    await expect(banners(page)).toHaveCount(banner ? 1 : 0)
    if (banner) await expect(banners(page)).toHaveAttribute('data-banner', banner)
    if (detail) await expect(banners(page)).toContainText(detail)
  })
}

test('送出異常與登入到期的提示各佔一行，離線時不要求重新登入', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await demo(page, 'createPending', 2)
  await demo(page, 'createNeedsAttention', 3)
  const banner = banners(page)
  await expect(banner).toHaveAttribute('data-banner', 'issue')
  await expect(banner).toHaveText('!有 3 則需要處理查看')
  await expect(banner.getByRole('button')).toHaveText(['查看'])

  await demo(page, 'pauseOnePending')
  await inject(page, { wait: 1 })
  await expect(banner).toHaveAttribute('data-banner', 'pause')

  await demo(page, 'expireLogin')
  await expect(banner).toHaveAttribute('data-banner', 'login')
  await expect(banner).toHaveText('!登入已到期待送 2 筆都還在這台裝置，重新登入後自動送出重新登入')
  await expect(banner.getByRole('button', { name: '重新登入' })).toBeEnabled()

  await inject(page, { offline: true })
  await expect(indicator(page)).toHaveAccessibleName('離線')
  await expect(banner).toHaveAttribute('data-banner', 'offline')
  await expect(banner).toContainText('待送 2 筆')
  await expect(banner).toContainText('恢復連線後要重新登入')
  await expect(banner.getByRole('button', { name: '重新登入' })).toHaveCount(0)
  await expect(banners(page)).toHaveCount(1)
})

test('超過 7 天和需要處理各自可開同一面板，關掉後焦點回到入口', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await page.clock.setFixedTime(new Date(2026, 10, 20, 10))
  await demo(page, 'createPending', 1, { ageMs: 8 * DAY_MS })
  await expect(indicator(page)).toHaveAccessibleName('待送 1')
  await expect(banners(page)).toContainText('最早一筆是 11/12 建立的')
  const view = banners(page).getByRole('button', { name: '查看' })
  for (const kind of ['old', 'issue']) {
    if (kind === 'issue') await demo(page, 'createNeedsAttention', 1)
    await expect(banners(page)).toHaveAttribute('data-banner', kind)
    await view.click()
    await expect(page.locator('[role="dialog"]')).toHaveCount(1)
    await expect(page.locator('[role="dialog"] h2')).toHaveText('連線與待送')
    await page.keyboard.press('Escape')
    await expect(page.locator('[role="dialog"]')).toHaveCount(0)
    await expect(view).toBeFocused()
  }
})

test('橫幅出現在頁首下方，只推移頁面內容', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  const header = page.locator('.ppt-header')
  const content = page.locator('[data-page]')
  const before = await header.boundingBox()
  const contentBefore = (await content.boundingBox()).y
  await demo(page, 'expireLogin')
  await expect(banners(page)).toHaveCount(1)
  const bannerBox = await banners(page).boundingBox()
  expect((await header.boundingBox()).y).toBe(before.y)
  expect(bannerBox.y).toBeGreaterThanOrEqual(before.y + before.height)
  expect((await content.boundingBox()).y).toBeGreaterThanOrEqual(contentBefore + bannerBox.height)
})

async function textBelow12(page) {
  return page.evaluate(() => {
    const small = []
    let checked = 0
    const walker = document.createTreeWalker(document.querySelector('.ppt-app'), NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (!node.textContent.trim() || !node.parentElement.getClientRects().length) continue
      checked++
      const size = parseFloat(getComputedStyle(node.parentElement).fontSize)
      if (size < 12) small.push(`${node.textContent.trim()}：${size}px`)
    }
    return { checked, small }
  })
}

async function expectAtLeast44(locator) {
  const box = await locator.boundingBox()
  expect(box.width, await locator.textContent()).toBeGreaterThanOrEqual(44)
  expect(box.height, await locator.textContent()).toBeGreaterThanOrEqual(44)
}

test('尺寸：橫幅按鈕、關閉鈕都不小於 44 見方，畫面上的字不小於 12 像素', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await demo(page, 'createNeedsAttention', 1)
  await expectAtLeast44(banners(page).getByRole('button', { name: '查看' }))
  let text = await textBelow12(page)
  expect(text.checked).toBeGreaterThan(2)
  expect(text.small).toEqual([])

  await demo(page, 'expireLogin')
  await expectAtLeast44(banners(page).getByRole('button', { name: '重新登入' }))

  await inject(page, { offline: true })
  await indicator(page).click()
  await expectAtLeast44(page.locator('[role="dialog"]').getByRole('button', { name: '關閉' }))
  text = await textBelow12(page)
  expect(text.small).toEqual([])
})
