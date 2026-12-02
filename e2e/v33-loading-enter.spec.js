import { expect, test } from '@playwright/test'
import { saveTestPin, pinPrompt, pinButton, pinHeader, typeTestPin } from './pin-fixture.js'
import { CLASS_B, DEMO_DAY, LOADING, boot, installReadGate, releaseRead, shot, snapshot, trackWrites, unchanged, waitRead } from './v33-fixture.js'

test.use({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })

for (const width of [1180, 390]) {
  test(`入班 ${width} 等本機設定，PIN 顯示前解除載入，換頁與背景刷新不重現`, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 })
    await page.clock.setFixedTime(DEMO_DAY)
    await boot(page, { path: './?demo=1' })
    await saveTestPin(page)
    await pinButton(pinHeader(page), '已解鎖').click()
    const writes = await trackWrites(page)
    const before = await snapshot(page)
    await page.evaluate(installReadGate, { kind: 'entry' })
    await page.context().setOffline(true)
    await page.evaluate(scope => { window.__enter = window.__pptTest.v33.enter(scope) }, CLASS_B)
    await waitRead(page)
    const loading = page.locator(LOADING)
    await expect(loading.getByRole('status')).toHaveText('載入中')
    await expect(pinPrompt(page)).toHaveCount(0)
    await expect(page.locator('[inert]:has(> .ppt-app)')).toBeAttached()
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement.closest('.ppt-loading-gate') === null)).toBe(true)
    await shot(page, 'g2-入班', loading)
    await releaseRead(page)
    await expect(loading).toHaveCount(0)
    await expect(pinPrompt(page)).toBeVisible()
    await typeTestPin(page)
    await expect(pinPrompt(page)).toHaveCount(0)
    expect(await page.evaluate(() => window.__enter)).toBe('map')
    await page.evaluate(() => {
      window.__pptTest.shell.navigate('work')
      window.__pptTest.v33.refresh()
    })
    await expect(loading).toHaveCount(0)
    await unchanged(page, before, writes)
  })
}

test('先後兩次進班的晚到讀取、拒絕與主動離班均釋放正確等待', async ({ page }) => {
  await page.clock.setFixedTime(DEMO_DAY)
  await boot(page)
  const writes = await trackWrites(page)
  const before = await snapshot(page)
  await page.evaluate(installReadGate, { kind: 'entry' })
  await page.evaluate(scope => { window.__older = window.__pptTest.v33.enter(scope) }, CLASS_B)
  await waitRead(page)
  await page.evaluate(() => { window.__newer = window.__pptTest.v33.enter() })
  await waitRead(page, 2)
  await releaseRead(page, 0, { keepHolding: true })
  expect(await page.evaluate(() => window.__older)).toBeNull()
  await expect(page.locator(LOADING)).toBeVisible()
  await releaseRead(page)
  expect(await page.evaluate(() => window.__newer)).toBe('map')
  await expect(page.locator(LOADING)).toHaveCount(0)
  await page.evaluate(() => { window.__v33ReadGate.reject = true })
  expect(await page.evaluate(scope => window.__pptTest.v33.enter(scope).catch(error => error.message), CLASS_B)).toBe('測試01讀取失敗')
  await expect(page.locator(LOADING)).toHaveCount(0)
  await page.evaluate(scope => {
    window.__v33ReadGate.reject = false
    window.__v33ReadGate.hold = true
    window.__late = window.__pptTest.v33.enter(scope)
  }, CLASS_B)
  await waitRead(page)
  await page.evaluate(() => window.__pptTest.studentMode.selectClass(null))
  await expect(page.locator(LOADING)).toHaveCount(0)
  await releaseRead(page)
  expect(await page.evaluate(() => window.__late)).toBeNull()
  await expect(page.locator('[data-page]')).toHaveCount(0)
  await unchanged(page, before, writes)
})
