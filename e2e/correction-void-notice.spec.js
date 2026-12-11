import { expect, test } from '@playwright/test'
import { button, enterCorrectionCheckin, openCorrection } from './correction-checkin-fixture.js'

test.use({ deviceScaleFactor: 1, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

const voidNotice = '這份作業已作廢，不能再記'
const seatsOf = dialog => dialog.locator('.ppt-correction-seats button')
const alertsOf = dialog => dialog.getByRole('alert')
const noticeOf = dialog => dialog.locator('.ppt-correction-entry__footer').getByRole('alert')
const queue = page => page.evaluate(async () => (await window.__pptTest.studentMode.inspect()).queue)
const setVoided = (page, taskId, voided) => page.evaluate(
  ({ taskId, voided }) => window.__pptTest.today.setTaskFields({ taskId, changes: { voided } }),
  { taskId, voided },
)

async function expectVoidedSeats(dialog) {
  const seats = seatsOf(dialog)
  await expect(seats).toHaveCount(25)
  await expect(seats.and(dialog.locator(':disabled[aria-pressed="false"]'))).toHaveCount(25)
  await expect(button(dialog, '全選')).toBeDisabled()
  await expect(button(dialog, '反向全選')).toBeDisabled()
  await expect(button(dialog, '送出')).toBeDisabled()
}

for (const [width, height] of [[1920, 1080], [1180, 820]]) {
  test(width + ' 寬開著記訂正作廢再恢復，保留手動選取且零寫入', async ({ page }) => {
    await page.setViewportSize({ width, height })
    const { taskId } = await enterCorrectionCheckin(page)
    const dialog = await openCorrection(page)
    const seats = seatsOf(dialog)
    const first = button(dialog, '1 號 測試01，未交')
    await expect(button(dialog, '送出 25 人')).toBeEnabled()
    await expect(alertsOf(dialog)).toHaveCount(0)
    await first.click()
    await expect(button(dialog, '送出 24 人')).toBeEnabled()

    await setVoided(page, taskId, true)
    await expectVoidedSeats(dialog)
    await expect(alertsOf(dialog)).toHaveCount(1)
    await expect(noticeOf(dialog)).toHaveText(voidNotice)
    expect(await queue(page)).toEqual([])

    await setVoided(page, taskId, false)
    await expect(alertsOf(dialog)).toHaveCount(0)
    await expect(first).toHaveAttribute('aria-pressed', 'false')
    await expect(seats.and(dialog.locator(':enabled[aria-pressed="true"]'))).toHaveCount(24)
    await expect(button(dialog, '送出 24 人')).toBeEnabled()
    expect(await queue(page)).toEqual([])
  })
}
