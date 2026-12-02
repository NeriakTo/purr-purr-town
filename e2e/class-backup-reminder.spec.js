import { expect, test } from '@playwright/test'
import { back, boot, intercept } from './teacher-entry-fixture.js'
import { card, day, enter, reminder } from './class-backup-fixture.js'

test('逾七天未送出與備份提醒各自顯示原位置和文案', async ({ page, context }) => {
  const calls = await intercept(context)
  await boot(page, '?demo=1')
  const towns = page.locator('[data-page="map"]')
  await expect(towns).toBeVisible()
  await back(page).click()
  await expect(card(page, '測試班').getByText(reminder, { exact: true })).toBeVisible({ timeout: 1800 })
  await expect(page.locator('[data-banner="old"]')).toHaveCount(0)
  await enter(page, '測試班')
  await page.evaluate(ageMs => window.__pptTest.demoClass.createPending(1, { ageMs }), 8 * day)
  await expect(page.locator('[data-banner="old"]')).toContainText('最早一筆是')
  await expect(page.getByText(reminder, { exact: true })).toHaveCount(0)
  await back(page).click()
  await expect(card(page, '測試班').getByText(reminder, { exact: true })).toBeVisible()
  expect(calls).toEqual([])
})
