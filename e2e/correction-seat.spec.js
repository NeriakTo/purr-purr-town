import { expect, test } from '@playwright/test'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { button, correctionDialog, correctionMenu, enterCorrectionCheckin, openCorrection, seat } from './correction-checkin-fixture.js'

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

test('開著記訂正時作業作廢，停用格子與送出且零寫入', async ({ page }) => {
  const { taskId } = await enterCorrectionCheckin(page)
  const dialog = await openCorrection(page)
  const seats = seatButtons(dialog)
  await expect(button(dialog, '送出 25 人')).toBeEnabled()
  await expect(seats.filter({ hasText: '未交' })).toHaveCount(25)
  const before = await queue(page)
  await page.evaluate(id => window.__pptTest.today.setTaskFields({ taskId: id, changes: { voided: true } }), taskId)
  await expect(seats).toHaveCount(25)
  await expect(seats.and(dialog.locator(':disabled[aria-pressed="false"]'))).toHaveCount(25)
  await expect(seats.filter({ hasText: '未交' })).toHaveCount(0)
  await expect(button(dialog, '送出')).toBeDisabled()
  await button(dialog, '取消').click()
  expect(await queue(page)).toEqual(before)
})

test('開窗時班級已封存，恢復使用後補上原本的預選', async ({ page }) => {
  await enterCorrectionCheckin(page)
  const initial = await openCorrection(page)
  const submitName = '送出 25 人'
  await expect(button(initial, submitName)).toBeEnabled()
  const selected = dialog => seatButtons(dialog).and(dialog.locator('[aria-pressed="true"]'))
  const eligibleNames = await selected(initial).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
  await button(initial, '取消').click()

  const command = await correctionMenu(page)
  await expect(command).toBeEnabled()
  // 同一個事件處理程序裡先寫封存狀態，再觸發已開啟的選單項目。
  await command.evaluate(async item => {
    await window.__pptTest.studentMode.setClassState({ classSummary: { status: 'archived' }, classSummaryRev: 8 })
    item.click()
  })
  const dialog = correctionDialog(page)
  await expect(dialog.getByText('這個班已封存，不能再記', { exact: true })).toBeVisible()
  await expect(seatButtons(dialog).and(dialog.locator(':disabled'))).toHaveCount(25)
  await expect(selected(dialog)).toHaveCount(0)
  await expect(button(dialog, '送出')).toBeDisabled()

  await page.evaluate(() => window.__pptTest.studentMode.setClassState({
    classSummary: { status: 'active' }, classSummaryRev: 9,
  }))
  await expect(dialog.getByText('這個班已封存，不能再記', { exact: true })).toHaveCount(0)
  await expect(seatButtons(dialog).and(dialog.locator(':enabled'))).toHaveCount(25)
  await expect(button(dialog, submitName)).toBeEnabled()
  expect(await selected(dialog).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))))
    .toEqual(eligibleNames)
  expect(await queue(page)).toEqual([])
})
