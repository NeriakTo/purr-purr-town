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

test('未登入：頁面上沒有同步指示、沒有橫幅，頁面區是空的', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await expect(page.locator('[data-sync-kind]')).toHaveCount(0)
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  await expect(page.locator('[data-page]')).toHaveCount(0)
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
