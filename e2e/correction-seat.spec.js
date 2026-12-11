import { expect, test } from '@playwright/test'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { button, enterCorrectionCheckin, openCorrection, seat } from './correction-checkin-fixture.js'

test.use({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

const seatButtons = dialog => dialog.locator('.ppt-correction-seats button')
const queue = page => page.evaluate(async () => (await window.__pptTest.studentMode.inspect()).queue)

test('記訂正保留空座號學生的未交、格高、預選和送出編號', async ({ page }) => {
  const { taskId } = await enterCorrectionCheckin(page)
  await page.evaluate(() => window.__pptTest.plaza.updateStudent(7, { seat_number: null }))
  const dialog = await openCorrection(page)
  const seats = seatButtons(dialog)
  await expect(seats).toHaveCount(25)
  const empty = seats.last()
  const numbered = seats.nth(23)
  await expect(numbered).toHaveAccessibleName('25 號 測試25，未交')
  await expect(empty).toHaveAccessibleName('測試07，未交')
  await expect(empty.locator('.ppt-correction-seat__number')).toHaveText('未交')
  await expect(numbered.locator('.ppt-correction-seat__number')).toHaveText('25未交')
  await expect(empty).toHaveAttribute('aria-pressed', 'true')
  expect((await empty.boundingBox()).height).toBe((await numbered.boundingBox()).height)
  expect(await dialog.innerText()).not.toMatch(/null|undefined/)
  await seat(dialog, 1).focus()
  await page.keyboard.press('Tab')
  await expect(seat(dialog, 2)).toBeFocused()
  await numbered.focus()
  await page.keyboard.press('Tab')
  await expect(empty).toBeFocused()
  const submit = button(dialog, '送出 25 人')
  await expect(submit).toBeEnabled()
  await submit.click()
  await expect(dialog).toHaveCount(0)
  const ids = Array.from({ length: 25 }, (_, index) => index + 1).filter(number => number !== 7).concat(7)
  expect((await queue(page)).map(({ type, payload }) => [type, payload.task_id, payload.student_id]))
    .toEqual(ids.map(number => ['correction.require', taskId, studentIdOf(number)]))
})
