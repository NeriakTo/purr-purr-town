import { revealWorkFunctions } from './work-menu-fixture.js'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { shot } from './comments-fixture.js'

test('評語設定已退場的老師密碼欄不出現，既有裝置值仍保留', async ({ page }) => {
  expect(new URL('http://127.0.0.1:' + process.env.PPT_E2E_WEB_PORT).hostname).toBe('127.0.0.1')
  expect(new URL(process.env.PPT_BACKEND_ORIGIN).hostname).toBe('127.0.0.1')
  await page.addInitScript(() => localStorage.setItem('ppt_comment_password', '測試舊站密碼'))
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.goto('./?demo=1')
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell))
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await revealWorkFunctions(page)
  await page.locator('.ppt-work-topbar').getByRole('button', { name: '村莊設定', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '村莊設定', exact: true })
  await dialog.getByRole('tab', { name: '評語設定', exact: true }).click()
  await expect(dialog.getByLabel('學期', { exact: true })).toBeVisible()
  await expect(dialog.getByLabel('老師密碼', { exact: true })).toHaveCount(0)
  await shot(page, dialog.getByRole('tabpanel'), '評語設定')
  await dialog.getByLabel('學期', { exact: true }).fill('115-2')
  await dialog.getByRole('button', { name: '儲存設定', exact: true }).click()
  expect(await page.evaluate(() => localStorage.getItem('ppt_comment_password'))).toBe('測試舊站密碼')
})
