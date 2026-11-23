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
