import { expect, test } from '@playwright/test'

const prompt = page => page.getByRole('alertdialog', { name: '輸入四位數 PIN' })
const work = page => page.locator('.ppt-work-topbar')
const button = (root, name) => root.getByRole('button', { name, exact: true })

async function demo(page) {
  await page.goto('./?demo=1&scenario=review')
  await page.waitForFunction(() => Boolean(window.__pptTest?.mapPage))
  await page.locator('[data-page]').waitFor()
  if (await work(page).count() === 0) await page.evaluate(() => window.__pptTest.shell.navigate('work'))
}
async function setPin(page) {
  await button(work(page), '村莊設定').first().click()
  const form = page.getByRole('dialog', { name: '村莊設定' })
  await form.getByLabel('四位數 PIN', { exact: true }).fill('2468')
  await form.getByLabel('再輸入一次').fill('2468')
  await button(form, '儲存 PIN').click()
  await expect(form.getByText('PIN 已儲存')).toBeVisible()
  await page.keyboard.press('Escape')
}
async function digits(page, value) {
  for (const digit of value) await button(prompt(page), digit).click()
}

test('設定 PIN 後鎖上，設定和評語要驗證，地圖仍可進入', async ({ page }) => {
  await demo(page)
  await setPin(page)
  await button(work(page), '鎖上').click()
  await expect(work(page).getByText('已鎖上', { exact: true })).toBeVisible()
  for (const name of ['村莊設定', '評語助手']) {
    await button(work(page), name).first().click()
    await expect(prompt(page)).toBeVisible()
    await button(prompt(page), '取消').click()
    await expect(page.getByRole('dialog', { name })).toHaveCount(0)
  }
  await button(work(page), '地圖').click()
  await expect(page.locator('[data-page="map"]')).toBeVisible()
})

test('冷卻跨重整保存，驗證成功後再重整仍解鎖，新開頁要求 PIN', async ({ page, context }) => {
  await page.clock.install()
  await demo(page)
  await setPin(page)
  await button(work(page), '鎖上').click()
  await button(work(page), '村莊設定').first().click()
  for (let count = 0; count < 5; count++) {
    await digits(page, '1111')
    if (count < 4) await expect(prompt(page).getByRole('status')).toHaveText('PIN 不正確，請重輸')
  }
  await expect(prompt(page).getByRole('status')).toContainText('秒再試')
  await page.reload()
  await expect(prompt(page)).toBeVisible()
  await expect(button(prompt(page), '2')).toBeDisabled()
  await page.clock.fastForward(31000)
  await digits(page, '2468')
  await expect(prompt(page)).toHaveCount(0)
  await expect(page.locator('[data-page="map"]')).toBeVisible()
  await page.reload()
  await expect(page.locator('[data-page="map"]')).toBeVisible()
  await expect(prompt(page)).toHaveCount(0)
  const other = await context.newPage()
  await other.goto(page.url())
  await expect(prompt(other)).toBeVisible()
})
