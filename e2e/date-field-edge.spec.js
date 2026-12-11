import { expect, test } from '@playwright/test'
import { button, calendar, enterPublish, field, openPublish } from './date-field-fixture.js'

test('9999 年 12 月只標示當月的選中日期', async ({ page }) => {
  await enterPublish(page)
  const publish = await openPublish(page)
  const due = field(publish, '截止日')
  await due.fill('9999/11/28')
  await due.click()
  const popup = calendar(page)
  await button(popup, '下個月').click()
  await expect(popup).toHaveAccessibleName('9999 年 12 月')
  await expect.soft(popup.locator('[data-day="9999-11-28"]')).toHaveAttribute('aria-pressed', 'false')
  const decemberDay = popup.locator('[data-day="9999-12-15"]')
  await decemberDay.click()
  await expect(due).toHaveValue('9999/12/15')
  await due.click()
  await expect(decemberDay).toHaveAttribute('aria-pressed', 'true')
})
