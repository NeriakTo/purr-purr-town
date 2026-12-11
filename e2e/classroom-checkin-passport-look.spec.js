import { expect, test } from '@playwright/test'
import { startCheckin } from './classroom-fixture.js'

test.use({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce' })

test('老師點收的小隊色點沿用一般廣場的顏色', async ({ page }) => {
  await startCheckin(page)
  await expect(page.locator('.ppt-checkin-area').first()).toBeVisible()
  const areas = page.locator('.ppt-checkin-area').filter({ has: page.locator('.ppt-plaza-flag') })
  const flags = await areas.evaluateAll(nodes => Object.fromEntries(nodes.map(area => [
    area.querySelector('h3').textContent.trim(),
    getComputedStyle(area.querySelector('.ppt-plaza-flag')).backgroundColor,
  ])))
  expect(Object.keys(flags).length).toBeGreaterThan(0)
  await page.locator('.ppt-checkin').getByRole('button', { name: '離開', exact: true }).click()
  for (const [name, color] of Object.entries(flags)) {
    const squad = page.locator('.ppt-plaza-squad').filter({ has: page.getByRole('heading', { name, exact: true }) })
    const normal = await squad.locator('.ppt-plaza-flag').evaluate(node => getComputedStyle(node).backgroundColor)
    expect.soft(color, name).not.toBe('rgba(0, 0, 0, 0)')
    expect.soft(color, name).toBe(normal)
  }
})
