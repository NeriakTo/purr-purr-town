import { deliveryDetails, seedDeliveryIssue } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'

// 新版入口骨架：未登入、四個整包寫入按鈕不出現、對外請求、減少動態。
// 狀態一律經測試入口（window.__pptTest）帶入，畫面上沒有切換狀態的控制項。
const READY = '.ppt-app[data-app-status="ready"]'
const BULK_WRITE_LABELS = ['還原村莊', '上傳到伺服器', '從伺服器拉取', '雲端上傳']

async function openEntry(page, path = './') {
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(path)
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell))
  return pageErrors
}

async function expectNoBulkWriteButtons(page) {
  const text = await page.locator('body').textContent()
  for (const label of BULK_WRITE_LABELS) {
    expect(text, `頁面文字出現「${label}」`).not.toContain(label)
    await expect(page.getByRole('button', { name: label, includeHidden: true }), `按鈕名稱出現「${label}」`).toHaveCount(0)
  }
}

function recordRequests(page) {
  const urls = []
  page.on('request', request => urls.push(request.url()))
  return urls
}

function foreignRequests(urls, origin) {
  return urls.filter(url => !url.startsWith('data:') && !url.startsWith('blob:') && new URL(url).origin !== origin)
}

test('未登入：顯示登入表單，沒有同步指示、橫幅或班務畫面', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await expect(page.locator('[data-sync-kind]')).toHaveCount(0)
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  await expect(page.locator('[data-page]')).toHaveCount(0)
  await expect(page.getByLabel('老師名稱', { exact: true })).toBeVisible()
  await expect(page.getByLabel('密碼', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '登入', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '進入村莊' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /建立村莊|建班/ })).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('四個整包寫入按鈕不出現：未登入的入口與共用視窗開著時', async ({ page }) => {
  await openEntry(page)
  await expectNoBulkWriteButtons(page)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  await expectNoBulkWriteButtons(page)
})

test('對外請求 0：未登入的入口開關視窗，請求全部是同一個來源', async ({ page, baseURL }) => {
  const urls = recordRequests(page)
  await openEntry(page)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  expect(urls.length).toBeGreaterThan(0)
  expect(foreignRequests(urls, new URL(baseURL).origin)).toEqual([])
})

async function enterDemoClass(page) {
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
}

const navigate = (page, target) => page.evaluate(name => window.__pptTest.shell.navigate(name), target)

test('四個整包寫入按鈕不出現：假資料班級的兩個頁面與「連線與待送」開著時', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await expectNoBulkWriteButtons(page)
  await navigate(page, 'work')
  await expect(page.locator('[data-page="work"]')).toHaveCount(1)
  await expectNoBulkWriteButtons(page)
  await seedDeliveryIssue(page)
  await deliveryDetails(page).click()
  await expect(page.locator('[role="dialog"] h2')).toHaveText('連線與待送')
  await expectNoBulkWriteButtons(page)
})

test('對外請求 0：帶 ?demo=1 開頁、切換頁面、開關視窗，請求全部是同一個來源', async ({ page, baseURL }) => {
  const urls = recordRequests(page)
  const pageErrors = await openEntry(page, './?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await navigate(page, 'work')
  await expect(page.locator('[data-page="work"]')).toHaveCount(1)
  await navigate(page, 'map')
  await expect(page.locator('[data-page="map"]')).toHaveCount(1)
  await seedDeliveryIssue(page)
  await deliveryDetails(page).click()
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await page.locator('[role="dialog"]').getByRole('button', { name: '關閉' }).click()
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  expect(foreignRequests(urls, new URL(baseURL).origin)).toEqual([])
  expect(pageErrors).toEqual([])
})

test('頁面切換：切到工作畫面再切回小鎮地圖，畫面上只有對應的掛載點，頁首與橫幅都還在', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: true }))
  await expect(page.locator('[data-banner=offline]')).toContainText('待送 0 筆')
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  for (const [target, label] of [['work', '工作畫面'], ['map', '小鎮地圖']]) {
    await navigate(page, target)
    await expect(page.locator('[data-page]')).toHaveCount(1)
    await expect(page.locator('[data-page]')).toHaveAttribute('data-page', target)
    await expect(page.getByRole('region', { name: label })).toHaveCount(1)
    await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
    await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('離線')
    await expect(page.locator('[data-banner=offline]')).toContainText('待送 0 筆')
  }
})

async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

for (const width of [1180, 820, 390]) {
  test(`寬度 ${width}：整頁沒有水平捲動（橫幅、頁首、視窗）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await openEntry(page)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await enterDemoClass(page)
    await page.evaluate(() => window.__pptTest.demoClass.createPending(128))
    await page.evaluate(() => window.__pptTest.demoClass.expireLogin())
    await expect(page.locator('[data-banner]')).toHaveAttribute('data-banner', 'login')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: true }))
    await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('離線')
    await expect(page.locator('[data-banner=offline]')).toContainText('待送 128 筆')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await seedDeliveryIssue(page)
    await page.locator('[data-sync-kind]').click()
    await expect(page.locator('[role="dialog"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
}

async function motionDurations(page) {
  return page.evaluate(() => {
    const seconds = value => value.split(',').map(part => parseFloat(part) || 0)
    const values = []
    for (const element of document.querySelectorAll('.ppt-app, .ppt-app *')) {
      const style = getComputedStyle(element)
      values.push(...seconds(style.animationDuration), ...seconds(style.transitionDuration))
    }
    return values
  })
}

test('減少動態：開了減少動態時，這一包的動畫與轉場時間都是 0', async ({ page }) => {
  await openEntry(page)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  // 對照組：平常有動畫或轉場，避免下面的檢查空過。
  expect((await motionDurations(page)).some(value => value > 0)).toBe(true)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  const durations = await motionDurations(page)
  expect(durations.length).toBeGreaterThan(0)
  expect(durations.filter(value => value > 0)).toEqual([])
})
