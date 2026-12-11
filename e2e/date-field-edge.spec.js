import { expect, test } from '@playwright/test'
import { button, calendar, enterPublish, field, openPublish } from './date-field-fixture.js'

test.use({ reducedMotion: 'reduce' })

test('9999 年 12 月只標示當月的選中日期', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-11T02:00:00Z'))
  await enterPublish(page)
  const publish = await openPublish(page)
  const due = field(publish, '截止日')
  await due.fill('9999/11/28')
  await due.click()
  const popup = calendar(page)
  // 走換月動作時保留文字框焦點，避免換月鈕停用縮短月曆的可檢查時間。
  await button(popup, '下個月').dispatchEvent('click')
  await expect(popup).toHaveAccessibleName('9999 年 12 月')
  await expect.soft(popup.locator('[data-day="9999-11-28"]')).toHaveAttribute('aria-pressed', 'false')
  const decemberDay = popup.locator('[data-day="9999-12-15"]')
  await decemberDay.click()
  await expect(due).toHaveValue('9999/12/15')
  await due.click()
  await expect(decemberDay).toHaveAttribute('aria-pressed', 'true')
})
