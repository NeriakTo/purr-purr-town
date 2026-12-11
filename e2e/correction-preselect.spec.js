import { expect, test } from '@playwright/test'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { button, correctionDialog, correctionMenu, enterCorrectionCheckin, openCorrection, seat } from './correction-checkin-fixture.js'

test.use({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

const allSeats = Array.from({ length: 25 }, (_, index) => index + 1)
const seats = dialog => button(dialog, /^\d+ 號 /)
const pressed = dialog => seats(dialog).and(dialog.locator('[aria-pressed="true"]'))
const queue = page => page.evaluate(async () => (await window.__pptTest.studentMode.inspect()).queue)

test('同次顯示預選及人數，只有待收、缺交及舊任務缺列顯示未交', async ({ page }) => {
  await enterCorrectionCheckin(page, {
    counts: { on_time: 3, late: 1, makeup: 1, pending: 1, missing: 1, leave: 1, exempt: 1, inactive: 1, none: 1 },
    homeAfter: [12], rounds: [13],
  })
  const dialog = await openCorrection(page)
  const blocked = new Map([[8, '請假'], [9, '免交'], [10, '沒指派'], [12, '在家自學'], [13, '訂正中']])
  const unsubmitted = new Set([6, 7, 11, ...allSeats.slice(13)])
  await expect(button(dialog, '送出 20 人')).toBeEnabled()
  await expect(seats(dialog)).toHaveCount(25)
  await expect(pressed(dialog)).toHaveCount(20)
  for (const number of allSeats) {
    const reason = blocked.get(number) ?? (unsubmitted.has(number) ? '未交' : '')
    const label = number + ' 號 測試' + String(number).padStart(2, '0') + (reason ? '，' + reason : '')
    await expect(seat(dialog, number)).toHaveAccessibleName(label)
    await expect(seat(dialog, number)).toHaveAttribute('aria-pressed', String(!blocked.has(number)))
    if (blocked.has(number)) await expect(seat(dialog, number)).toBeDisabled()
    else await expect(seat(dialog, number)).toBeEnabled()
  }
})

test('首個畫面的送出停用，打開後立刻反向全選會清空預選', async ({ page }) => {
  await enterCorrectionCheckin(page)
  const command = await correctionMenu(page)
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const form = document.querySelector('[role="dialog"] .ppt-correction-record')
      if (!form) return
      const submit = form.querySelector('button[type="submit"]')
      window.correctionFirstPaint = {
        submit: [submit.textContent.trim(), submit.disabled],
        bulk: Array.from(form.querySelectorAll('.ppt-correction-bulk button'), node => node.disabled),
        seats: Array.from(form.querySelectorAll('.ppt-correction-seats button'), node => node.disabled),
      }
      observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  await command.click()
  const dialog = correctionDialog(page)
  await button(dialog, '反向全選').click()
  expect(await page.evaluate(() => window.correctionFirstPaint)).toEqual({
    submit: ['送出', true], bulk: [true, true], seats: [],
  })
  await expect(pressed(dialog)).toHaveCount(0)
  await expect(button(dialog, '送出')).toBeDisabled()
  await button(dialog, '全選').click()
  await expect(pressed(dialog)).toHaveCount(25)
  await expect(button(dialog, '送出 25 人')).toBeEnabled()
})

test('點掉三人只依座號送出其餘二十二人，結果列可一次復原', async ({ page }) => {
  const { taskId } = await enterCorrectionCheckin(page)
  const dialog = await openCorrection(page)
  await expect(button(dialog, '送出 25 人')).toBeEnabled()
  const removed = [3, 10, 18]
  for (const number of removed) await seat(dialog, number).click()
  await expect(button(dialog, '送出 22 人')).toBeEnabled()
  await button(dialog, '送出 22 人').click()
  await expect(dialog).toHaveCount(0)
  const sent = await queue(page)
  expect(sent.map(({ type, payload }) => [type, payload.task_id, payload.student_id]))
    .toEqual(allSeats.filter(number => !removed.includes(number)).map(number => ['correction.require', taskId, studentIdOf(number)]))
  await button(page.locator('.ppt-correction-result'), '復原').click()
  await expect.poll(async () => (await queue(page)).map(({ op_id, status }) => [op_id, status]))
    .toEqual(sent.map(({ op_id }) => [op_id, 'cancelling']))
})

test('讀取更新會排除變成免交的人，保留點掉的人與新可選者的選取', async ({ page }) => {
  const { taskId, submissions } = await enterCorrectionCheckin(page, { counts: { exempt: 1 } })
  const dialog = await openCorrection(page)
  await expect(button(dialog, '送出 24 人')).toBeEnabled()
  await seat(dialog, 3).click()
  const changes = [[1, 'pending'], [2, 'exempt']].map(([number, status]) => {
    const row = submissions.find(item => item.key.student_id === studentIdOf(number))
    return { ...row, rev: row.rev + 1, value: { ...row.value, status } }
  })
  await page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows), changes)
  await expect(seat(dialog, 1)).toBeEnabled()
  await expect(seat(dialog, 1)).toHaveAttribute('aria-pressed', 'false')
  await expect(seat(dialog, 2)).toBeDisabled()
  await expect(seat(dialog, 2)).toHaveAttribute('aria-pressed', 'false')
  await expect(seat(dialog, 3)).toHaveAttribute('aria-pressed', 'false')
  await expect(pressed(dialog)).toHaveCount(22)
  await button(dialog, '送出 22 人').click()
  await expect(dialog).toHaveCount(0)
  expect((await queue(page)).map(({ type, payload }) => [type, payload.task_id, payload.student_id]))
    .toEqual(allSeats.slice(3).map(number => ['correction.require', taskId, studentIdOf(number)]))
})

test('預估已改回待收但確認列仍免交，整批拒絕並保留選取', async ({ page }) => {
  const { taskId } = await enterCorrectionCheckin(page, { counts: { exempt: 1 } })
  await page.evaluate(input => window.__pptTest.workPage.setSubmissionStatus(input), {
    taskId, studentId: studentIdOf(1), status: 'pending',
  })
  const before = await queue(page)
  const dialog = await openCorrection(page)
  await button(dialog, '全選').click()
  await expect(pressed(dialog)).toHaveCount(25)
  await button(dialog, '送出 25 人').click()
  await expect(dialog.getByRole('alert')).toHaveText('訂正狀態已更新。')
  await expect(dialog).toBeVisible()
  await expect(pressed(dialog)).toHaveCount(25)
  expect(await queue(page)).toEqual(before)
})
