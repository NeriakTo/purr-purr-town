import { expect } from '@playwright/test'

export async function expectCheckinReturn(page, card) {
  await expect(page.locator('.ppt-checkin')).toHaveCount(0)
  await expect(page.locator('.ppt-plaza')).toBeVisible()
  await expect(card.locator('[data-checked-in="true"]')).toHaveText('已點收')
  await expect(page.locator('.ppt-checkin-result')).toHaveCount(0)
  await expect(page.locator('.ppt-plaza[data-checkin-round]')).toHaveCount(0)
}
