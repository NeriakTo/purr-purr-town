import { expect } from '@playwright/test'

export const pinPrompt = page => page.getByRole('alertdialog', { name: '輸入四位數 PIN' })
export const pinHeader = page => page.locator('.ppt-work-topbar')
export const pinButton = (root, name) => root.getByRole('button', { name, exact: true })

export async function saveTestPin(page, { beforeSave } = {}) {
  const menu = pinButton(pinHeader(page), '功能選單')
  if (await menu.isVisible()) await menu.click()
  await pinButton(pinHeader(page), '村莊設定').click()
  const settings = page.getByRole('dialog', { name: '村莊設定' })
  await expect(settings.getByRole('heading', { name: '設定四位數 PIN' })).toBeVisible()
  await beforeSave?.()
  await settings.getByLabel('四位數 PIN', { exact: true }).fill('2468')
  await settings.getByLabel('再輸入一次').fill('2468')
  await pinButton(settings, '儲存 PIN').click()
  await expect(settings.getByText('PIN 已儲存')).toBeVisible()
  await page.keyboard.press('Escape')
  if (await menu.isVisible()) await page.keyboard.press('Escape')
  await expect(pinButton(pinHeader(page), '已解鎖')).toBeVisible()
  await page.evaluate(() => document.activeElement?.blur())
}

export async function typeTestPin(page, value = '2468') {
  for (const digit of value) await pinButton(pinPrompt(page), digit).click()
}
