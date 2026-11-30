import { expect, test } from '@playwright/test'

async function enter(page) {
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
}

test('正式入口打開 W10，從列表進編輯再返回並還焦', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await enter(page)
  const entry = page.getByRole('button', { name: '小隊管理', exact: true })
  await entry.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '小隊管理' })
  await expect(dialog).toBeVisible()
  const card = dialog.getByRole('button', { name: /A 小隊/ })
  await expect(card).toBeVisible({ timeout: 3000 })
  await expect(dialog.getByText('待分配村民', { exact: true })).toBeVisible()
  await expect(dialog.getByText('點選小隊卡片進行編輯', { exact: true })).toHaveCount(0)
  await card.click()
  await expect(dialog.getByText('正在編輯：A 小隊')).toBeVisible()
  const name = dialog.getByLabel('小隊名稱')
  await expect(name).toBeFocused()
  await expect(dialog.getByText('寫座號，不寫姓名或綽號', { exact: true })).toHaveCount(0)
  await expect(name).not.toHaveAttribute('aria-describedby')
  await dialog.getByRole('button', { name: '返回列表' }).click()
  await expect(card).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
})
