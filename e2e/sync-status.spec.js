import { expect, test } from '@playwright/test'

// 頁首同步指示與最上方橫幅：假資料班級、七種指示、五種橫幅、按鈕與字的尺寸。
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

test('假資料班級：頁首顯示「測試班」、指示是「已同步」；建立 2 筆待送後是「待送 2」', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await enterDemoClass(page)
  await expect(indicator(page)).toHaveCount(1)
  await expect(indicator(page)).toHaveAttribute('data-sync-kind', 'ok')
  await expect(indicator(page)).toHaveText(/^\S*\s*已同步$/)
  await demo(page, 'createPending', 2)
  await expect(indicator(page)).toHaveAttribute('data-sync-kind', 'q')
  await expect(indicator(page)).toContainText('待送 2')
  await expect(banners(page)).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

const INDICATOR_CASES = [
  { name: '已同步', kind: 'ok', text: '已同步', banner: null, setup: async () => {} },
  { name: '待送', kind: 'q', text: '待送 2', banner: null, setup: page => demo(page, 'createPending', 2) },
  { name: '要處理', kind: 'issue', text: '要處理 3', banner: 'issue', setup: page => demo(page, 'createNeedsAttention', 3) },
  {
    name: '同步暫停', kind: 'pause', text: '同步暫停', banner: 'pause',
    setup: async page => { await demo(page, 'createPending', 3); await demo(page, 'pauseOnePending'); await inject(page, { wait: 2 }) },
  },
  {
    name: '請登入', kind: 'login', text: '請登入', banner: 'login',
    setup: async page => { await demo(page, 'createPending', 2); await demo(page, 'expireLogin') },
  },
  {
    name: '離線', kind: 'offline', text: '離線', banner: 'offline',
    setup: async page => { await demo(page, 'createPending', 2); await inject(page, { offline: true }) },
  },
  {
    name: '卡住', kind: 'stuck', text: '卡住 1', banner: null,
    setup: async page => { await demo(page, 'createPending', 3); await inject(page, { stuck: 1, wait: 2 }) },
  },
]

for (const { name, kind, text, banner, setup } of INDICATOR_CASES) {
  test(`七種指示：${name}，畫面上只有一個指示，橫幅照規則 0 或 1 條`, async ({ page }) => {
    await openEntry(page)
    await enterDemoClass(page)
    await setup(page)
    await expect(indicator(page)).toHaveAttribute('data-sync-kind', kind)
    await expect(indicator(page)).toHaveCount(1)
    await expect(indicator(page)).toContainText(text)
    await expect(banners(page)).toHaveCount(banner ? 1 : 0)
    if (banner) await expect(banners(page)).toHaveAttribute('data-banner', banner)
  })
}

test('五種橫幅的字與按鈕', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await demo(page, 'createPending', 2)
  await demo(page, 'createNeedsAttention', 3)
  const banner = banners(page)
  await expect(banner).toHaveAttribute('data-banner', 'issue')
  await expect(banner).toContainText('有 3 則需要處理')
  await expect(banner.getByRole('button')).toHaveText(['查看'])

  await demo(page, 'pauseOnePending')
  await inject(page, { wait: 1 })
  await expect(banner).toHaveAttribute('data-banner', 'pause')
  await expect(banner).toContainText('伺服器連續出錯，後面 1 筆在等')

  await demo(page, 'expireLogin')
  await expect(banner).toHaveAttribute('data-banner', 'login')
  await expect(banner).toContainText('待送 2 筆都還在這台裝置，重新登入後自動送出')
  await expect(banner.getByRole('button', { name: '重新登入' })).toBeEnabled()

  await inject(page, { offline: true })
  await expect(banner).toHaveAttribute('data-banner', 'offline')
  await expect(banner).toContainText('資料已存在這台裝置，待送 2 筆，連線後自動送出')
  await expect(banner).toContainText('恢復連線後要重新登入')
  await expect(banner.getByRole('button')).toHaveCount(0)
  await expect(banners(page)).toHaveCount(1)
})

test('有待送放超過 7 天：指示是待送時出這一條，按「查看」開「連線與待送」，關掉後焦點回到「查看」', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await demo(page, 'createPending', 1, { ageMs: 8 * DAY_MS })
  await expect(indicator(page)).toHaveAttribute('data-sync-kind', 'q')
  await expect(banners(page)).toHaveAttribute('data-banner', 'old')
  await expect(banners(page)).toContainText('有待送放超過 7 天')
  await expect(banners(page)).toContainText(/最早一筆是 \d{1,2}\/\d{1,2} 建立的/)
  const view = banners(page).getByRole('button', { name: '查看' })
  await view.click()
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  await expect(page.locator('[role="dialog"] h2')).toHaveText('連線與待送')
  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await expect(view).toBeFocused()
})

test('橫幅出現時整頁往下移一列', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  const header = page.locator('.ppt-header')
  const before = (await header.boundingBox()).y
  await inject(page, { offline: true })
  await expect(banners(page)).toHaveCount(1)
  const bannerBox = await banners(page).boundingBox()
  const after = (await header.boundingBox()).y
  expect(after).toBeGreaterThanOrEqual(before + bannerBox.height)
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

test('尺寸：同步指示、橫幅按鈕、關閉鈕都不小於 44 見方，畫面上的字不小於 12 像素', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await demo(page, 'createNeedsAttention', 1)
  await expectAtLeast44(indicator(page))
  await expectAtLeast44(banners(page).getByRole('button', { name: '查看' }))
  let text = await textBelow12(page)
  expect(text.checked).toBeGreaterThan(2)
  expect(text.small).toEqual([])

  await demo(page, 'expireLogin')
  await expectAtLeast44(banners(page).getByRole('button', { name: '重新登入' }))

  await indicator(page).click()
  await expectAtLeast44(page.locator('[role="dialog"]').getByRole('button', { name: '關閉' }))
  text = await textBelow12(page)
  expect(text.small).toEqual([])
})
