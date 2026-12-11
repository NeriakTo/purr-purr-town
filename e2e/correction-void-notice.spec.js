import { expect, test } from '@playwright/test'
import { button, correctionDialog, correctionMenu, enterCorrectionCheckin, openCorrection } from './correction-checkin-fixture.js'
import { measureVoidNotice, nameSyntheticClassAndGroups } from './void-notice-measure.js'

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
  test(width + ' 寬開著記訂正作廢再恢復，保留手動選取且零寫入', async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    const { taskId } = await enterCorrectionCheckin(page)
    await nameSyntheticClassAndGroups(page)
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

    await measureVoidNotice(page, info, '記訂正作廢', dialog, { notice: noticeOf(dialog) })
    await setVoided(page, taskId, false)
    await expect(alertsOf(dialog)).toHaveCount(0)
    await expect(first).toHaveAttribute('aria-pressed', 'false')
    await expect(seats.and(dialog.locator(':enabled[aria-pressed="true"]'))).toHaveCount(24)
    await expect(button(dialog, '送出 24 人')).toBeEnabled()
    expect(await queue(page)).toEqual([])
  })
}

test('開窗當下作業已作廢，恢復可用才預選全班且零寫入', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const { taskId } = await enterCorrectionCheckin(page)
  await nameSyntheticClassAndGroups(page)
  const command = await correctionMenu(page)
  await expect(command).toBeEnabled()
  // 同一個事件處理程序裡先寫作廢狀態，再觸發已開啟的選單項目。
  await command.evaluate(async (item, id) => {
    await window.__pptTest.today.setTaskFields({ taskId: id, changes: { voided: true } })
    item.click()
  }, taskId)
  const dialog = correctionDialog(page)
  await expectVoidedSeats(dialog)
  await expect.soft(alertsOf(dialog)).toHaveCount(1, { timeout: 1500 })
  await expect.soft(noticeOf(dialog)).toHaveText(voidNotice, { timeout: 1500 })
  expect(await queue(page)).toEqual([])

  await setVoided(page, taskId, false)
  await expect(alertsOf(dialog)).toHaveCount(0)
  const seats = seatsOf(dialog)
  await expect(seats.and(dialog.locator(':enabled'))).toHaveCount(25)
  await expect(seats.and(dialog.locator('[aria-pressed="true"]'))).toHaveCount(25)
  await expect(button(dialog, '送出 25 人')).toBeEnabled()
  expect(await queue(page)).toEqual([])
})
