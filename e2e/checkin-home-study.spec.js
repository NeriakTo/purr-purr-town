import { expect, test } from '@playwright/test'
import { button, checkinCard, enterCorrectionCheckin, openCheckin, title, todayCard } from './correction-checkin-fixture.js'

test.use({ viewport: { width: 1830, height: 974 }, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

test('全班點收只寫截止日，無繳交列的在家自學仍可開護照', async ({ page }) => {
  await enterCorrectionCheckin(page, {
    homeBefore: [21], homeAfter: [22], marks: { 7: 'exempt', 15: 'exempt', 16: 'leave' },
  })
  const root = await openCheckin(page)
  await expect(root.locator('.ppt-checkin-head p')).toHaveText('截止 12/11')
  const home = checkinCard(page, 21)
  await expect(home).toHaveAttribute('data-status', 'unavailable')
  await expect(home).toHaveCSS('border-top', '1px dashed rgb(220, 211, 196)')
  await expect(home).toHaveCSS('background-color', 'rgb(247, 243, 236)')
  await expect(home).toHaveCSS('box-shadow', 'none')
  await expect(button(home, '21號 測試21，在家自學')).toBeDisabled()
  await expect(home.locator('.ppt-checkin-card__status-text')).toHaveText('在家自學')
  const house = home.locator('.ppt-checkin-card__dot img')
  await expect(house).toHaveAttribute('src', /\/home-study-[\w-]+\.png$/)
  await expect(house).toHaveCSS('width', '16px')
  await expect(house).toHaveCSS('height', '16px')

  const exempt = checkinCard(page, 7)
  const leave = checkinCard(page, 16)
  await expect(button(exempt, '7號 測試07，免交')).toBeDisabled()
  for (const property of ['background-color', 'border-top']) {
    await expect(exempt).toHaveCSS(property, await leave.evaluate((node, name) =>
      getComputedStyle(node).getPropertyValue(name), property))
  }
  await expect(exempt).toHaveCSS('border-top-style', 'solid')
  await expect(root.getByText('其餘 21 人會記準時', { exact: true })).toBeVisible()
  const mark = checkinCard(page, 22).locator('.ppt-checkin-card__mark')
  await expect(mark).toBeEnabled()
  await expect(mark).toHaveAccessibleName('22號 測試22，待收')
  await mark.click()
  await expect(mark).toHaveAccessibleName('22號 測試22，缺交')
  await expect(root.getByText('其餘 20 人會記準時', { exact: true })).toBeVisible()
  const passport = button(home, '21號 測試21，護照')
  await expect(passport).toBeEnabled()
  await passport.click()
  await expect(page.getByRole('dialog', { name: '21號 測試21', exact: true })).toBeVisible()
})

test('部分指派的點收頁首保留指派人數', async ({ page }) => {
  await enterCorrectionCheckin(page, { counts: { inactive: 1 } })
  const root = await openCheckin(page)
  await expect(root.locator('.ppt-checkin-head p')).toHaveText('截止 12/11｜選了 24 人')
})

for (const assigned of [25, 24]) {
  test('廣場現況顯示 ' + assigned + ' 人作業的截止日及部分指派', async ({ page }) => {
    await enterCorrectionCheckin(page, { counts: { on_time: assigned, inactive: 25 - assigned } })
    await todayCard(page).locator('.ppt-today-card__body').click()
    const overview = page.locator('.ppt-plaza__result-task')
    await expect(overview.locator('strong')).toHaveText('現況｜' + title)
    await expect(overview.locator('span')).toHaveText(assigned === 25 ? '截止 12/11' : '截止 12/11｜選了 24 人')
  })
}
