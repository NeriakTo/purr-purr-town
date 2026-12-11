import { expect, test } from '@playwright/test'
import { openCorrection, seat } from './correction-checkin-fixture.js'
import {
  button, calendar, calendarCorners, enterDatePage, enterPublish, field, inspect, isoDate,
  openEdit, openFunction, openPublish, openRound, shownDate,
} from './date-field-fixture.js'

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })
const invalidDates = ['2026/12', '2026/02/30', '0000/01/01', '115/12/20', '合成']

for (const locale of ['en-US', 'zh-TW']) {
  test.describe(locale, () => {
    test.use({ locale })
    test('發布截止日顯示固定斜線，送出的日期與畫面同一天', async ({ page, context }) => {
      await page.clock.setFixedTime(new Date('2026-12-19T02:00:00Z'))
      await enterPublish(page)
      const form = await openPublish(page)
      const date = field(form, '截止日')
      await expect(date).toHaveValue(shownDate(isoDate))
      await expect(date).toHaveAccessibleName('截止日')
      await date.fill('2026/12/20')
      await field(form, '任務名稱').fill('合成發布日期')
      await context.setOffline(true)
      await date.press('Enter')
      await expect(form).toHaveCount(0)
      const { queue } = await inspect(page)
      expect(queue.map(op => [op.type, op.payload.due_on])).toEqual([['task.create', isoDate]])
    })
  })
}

test('發布截止日整理打字，保留不合法文字並停用發布', async ({ page }) => {
  await enterPublish(page)
  const form = await openPublish(page)
  const date = field(form, '截止日')
  const title = field(form, '任務名稱')
  const submit = button(form, '發布')
  await title.fill('合成日期')
  for (const input of ['2026/12/20', isoDate, '２０２６／１２／２０', '20261220']) {
    await date.fill(input)
    await expect(date).toHaveValue(shownDate(isoDate))
    await expect(submit).toBeEnabled()
  }
  for (const input of ['2026/1/5', ' 2026/01/05 ']) {
    await date.fill(input)
    await expect(date).toHaveValue(input)
    await title.focus()
    await expect(date).toHaveValue('2026/01/05')
  }
  for (const input of invalidDates) {
    await date.fill(input)
    await expect(date).not.toHaveAttribute('data-date-invalid', 'true')
    await expect(submit).toBeDisabled()
    await title.focus()
    await expect(date).toHaveValue(input)
    await expect(date).toHaveAttribute('aria-invalid', 'true')
    await expect(date).toHaveAttribute('data-date-invalid', 'true')
  }
  await date.fill('')
  await title.focus()
  await expect(date).not.toHaveAttribute('data-date-invalid', 'true')
  await expect(submit).toBeDisabled()
  expect((await inspect(page)).queue).toEqual([])
})

test('滑鼠留在截止日文字框，換月、補日、外點與離焦都照常', async ({ page }) => {
  await enterPublish(page)
  const form = await openPublish(page)
  const date = field(form, '截止日')
  const popup = calendar(page)
  await date.fill(isoDate)
  await date.focus()
  await expect(popup).toHaveCount(0)
  await date.click()
  await expect(date).toBeFocused()
  await expect(date).toHaveAccessibleName('截止日')
  await expect(popup).toHaveAccessibleName('2026 年 12 月')
  await popup.getByText('日', { exact: true }).click()
  await expect(popup).toBeVisible()
  await button(popup, '下個月').click()
  await expect(button(popup, '下個月')).toBeFocused()
  await expect(popup).toHaveAccessibleName('2027 年 1 月')
  await button(popup, '上個月').click()
  await expect(popup).toHaveAccessibleName('2026 年 12 月')
  await popup.locator('[data-day="2026-11-29"]').click()
  await expect(date).toHaveValue('2026/11/29')
  await expect(date).toBeFocused()
  await expect(popup).toHaveCount(0)
  await date.click()
  await date.fill('2026/1/5')
  await expect(popup).toHaveAccessibleName('2026 年 1 月')
  await date.press('Enter')
  await expect(popup).toHaveCount(0)
  await date.click()
  await date.press('Tab')
  await expect(popup).toHaveCount(0)
  await date.click()
  await page.mouse.click(2, 2)
  await expect(date).not.toBeFocused()
  await expect(popup).toHaveCount(0)
  await expect(date).toHaveValue('2026/01/05')
})

test('鍵盤開月曆並循環 Tab，確認和跳出都返回文字框', async ({ page }) => {
  await enterPublish(page)
  const date = field(await openPublish(page), '截止日')
  const popup = calendar(page)
  await date.fill(isoDate)
  await date.press('Alt+ArrowDown')
  await expect(popup.locator('[data-day="2026-12-20"]')).toBeFocused()
  await button(popup, '上個月').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(popup.locator('[data-day]').last()).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button(popup, '上個月')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(popup).toHaveCount(0)
  await expect(date).toBeFocused()
  await expect(date).toHaveValue('2026/12/20')
  await date.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(date).toBeFocused()
  await date.press('ArrowDown')
  await popup.locator('[data-day="2026-12-21"]').focus()
  await page.keyboard.press('Space')
  await expect(popup).toHaveCount(0)
  await expect(date).toHaveValue('2026/12/21')
  await expect(date).toBeFocused()
})

test.describe('觸控日期欄', () => {
  test.use({ hasTouch: true })
  test('點文字框把焦點移入月曆，點一天即選取', async ({ page }) => {
    await enterPublish(page)
    const date = field(await openPublish(page), '截止日')
    await date.fill(isoDate)
    await date.tap()
    const popup = calendar(page)
    await expect(popup.locator('[data-day="2026-12-20"]')).toBeFocused()
    await popup.locator('[data-day="2026-12-21"]').tap()
    await expect(popup).toHaveCount(0)
    await expect(date).toHaveValue('2026/12/21')
  })
})

test('編輯截止日擋下不合法文字並保留視窗，最後送出資料日期', async ({ page, context }) => {
  await enterDatePage(page, { width: 390, height: 450 })
  const root = await openEdit(page)
  const date = field(root, '截止日')
  const save = button(root, '儲存變更')
  await expect(date).toHaveAccessibleName('截止日')
  await expect(date).toHaveCSS('padding-right', '38px')
  for (const input of [...invalidDates, '']) {
    await date.fill(input)
    await expect(save).toBeDisabled()
  }
  await date.fill('20261220')
  await expect(date).toHaveValue('2026/12/20')
  await date.press('ArrowDown')
  await expect(calendar(page).locator('[data-day="2026-12-20"]')).toBeFocused()
  await expect.poll(() => calendarCorners(calendar(page))).toEqual({ inside: true, corners: [true, true, true, true] })
  await page.keyboard.press('Escape')
  await expect(calendar(page)).toHaveCount(0)
  await expect(root).toBeVisible()
  await expect(date).toBeFocused()
  await context.setOffline(true)
  await save.click()
  await expect(root).toHaveCount(0)
  const { queue } = await inspect(page)
  expect(queue.map(op => [op.type, op.payload.due_on])).toEqual([['task.update', isoDate]])
})

for (const [width, height] of [[1920, 1080], [1830, 974], [1180, 820], [390, 844]]) {
  test(`${width} 寬記訂正的期限與備註符合欄寬、間距及輸入框樣式`, async ({ page }) => {
    await enterDatePage(page, { width, height })
    const root = await openCorrection(page)
    const date = field(root, '期限（選填）')
    const note = field(root, '備註（選填）')
    await expect(date).toHaveAttribute('type', 'text')
    const [left, right] = await Promise.all([date.boundingBox(), note.boundingBox()])
    expect(left.height).toBe(44)
    expect(right.height).toBe(44)
    expect(left.width).toBeCloseTo(right.width, 1)
    if (width > 760) {
      expect(left.y).toBeCloseTo(right.y, 1)
      expect(right.x - left.x - left.width).toBeCloseTo(12, 1)
    } else {
      expect(left.x).toBe(right.x)
      expect(right.y).toBeGreaterThan(left.y + left.height)
    }
    await expect(date).toHaveCSS('padding', '0px 38px 0px 12px')
    await expect(note).toHaveCSS('padding', '0px 12px')
    for (const input of [date, note]) {
      await expect(input).toHaveCSS('border-radius', '10px')
      await expect(input).toHaveCSS('border-top-width', '1px')
    }
  })
}

test('記訂正期限攔下未完成日期，送出值為資料日期或空值', async ({ page, context }) => {
  await enterDatePage(page)
  const root = await openCorrection(page)
  const date = field(root, '期限（選填）')
  const note = field(root, '備註（選填）')
  const submit = button(root, /^送出 \d+ 人$/)
  if (await submit.isDisabled()) await seat(root, 1).click()
  await expect(date).toHaveAccessibleName('期限（選填）')
  for (const input of invalidDates) {
    await date.fill(input)
    await submit.click()
    await expect(date).toHaveValue(input)
    await expect(date).toHaveJSProperty('validationMessage', '請輸入有效日期。')
    expect((await inspect(page)).queue).toEqual([])
  }
  await date.fill('2026/12/20')
  await date.press('ArrowDown')
  await expect.poll(() => calendarCorners(calendar(page))).toEqual({ inside: true, corners: [true, true, true, true] })
  await page.keyboard.press('Escape')
  await expect(root).toBeVisible()
  await expect(date).toBeFocused()
  await note.fill('合成訂正備註')
  await context.setOffline(true)
  await submit.click()
  await expect(root).toHaveCount(0)
  const { queue } = await inspect(page)
  expect(queue.length).toBeGreaterThan(0)
  expect(queue.map(op => [op.type, op.payload.due_on, op.payload.note]))
    .toEqual(Array.from({ length: queue.length }, () => ['correction.require', isoDate, '合成訂正備註']))

  const second = await openCorrection(page)
  const secondDate = field(second, '期限（選填）')
  await secondDate.fill(isoDate)
  await secondDate.fill('')
  await seat(second, 3).click()
  await button(second, /^送出 \d+ 人$/).click()
  await expect(second).toHaveCount(0)
  const next = (await inspect(page)).queue.slice(queue.length)
  expect(next.map(op => [op.type, op.payload.due_on])).toEqual([['correction.require', null]])
})

for (const [width, height] of [[1180, 820], [390, 844]]) {
  test(`${width} 寬改期限的月曆未裁切，Esc 優先關月曆`, async ({ page }) => {
    await enterDatePage(page, { width, height })
    const root = await openRound(page)
    const date = field(root, '期限（可空白）')
    await expect(date).toBeFocused()
    await expect(calendar(page)).toHaveCount(0)
    await expect(date).toHaveAttribute('data-correction-date', 'true')
    await expect(date).toHaveCSS('padding', '0px 10px')
    await expect(root.locator('[data-date-field] svg')).toHaveCount(0)
    await date.press('ArrowDown')
    await expect(calendar(page).locator('[data-day="2026-12-11"]')).toBeFocused()
    await expect.poll(() => calendarCorners(calendar(page))).toEqual({ inside: true, corners: [true, true, true, true] })
    await page.keyboard.press('Escape')
    await expect(root).toBeVisible()
    await expect(date).toBeFocused()
    await expect(calendar(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(root).toHaveCount(0)
  })
}

test('輪次期限擋下不合法的字，再以有效資料日期送出', async ({ page, context }) => {
  await enterDatePage(page)
  const root = await openRound(page)
  const date = field(root, '期限（可空白）')
  for (const input of invalidDates) {
    await date.fill(input)
    await button(root, '儲存變更').click()
    await expect(root.getByRole('alert')).toHaveText('請輸入有效日期。')
    await expect(date).toHaveValue(input)
    expect((await inspect(page)).queue).toEqual([])
  }
  await date.fill(isoDate)
  await expect(date).toHaveValue(shownDate(isoDate))
  await expect(date).not.toHaveAttribute('data-date-invalid', 'true')
  await context.setOffline(true)
  await date.press('Enter')
  await expect(root).toHaveCount(0)
  expect((await inspect(page)).queue.map(op => [op.type, op.payload.due_on])).toEqual([['correction.set_due', isoDate]])
})

for (const [raw, expected] of [[isoDate, isoDate], ['', null]]) {
  test(`退回重訂送出下一輪期限 ${raw || '空值'}`, async ({ page, context }) => {
    await enterDatePage(page)
    const root = await openRound(page, '退回重訂')
    const date = field(root, '下一輪期限（可空白）')
    await date.fill(isoDate)
    await date.fill(raw)
    await expect(date).toHaveValue(shownDate(raw))
    await context.setOffline(true)
    await button(root, '退回重訂').click()
    await expect(root).toHaveCount(0)
    expect((await inspect(page)).queue.map(op => [op.type, op.payload.next_due_on])).toEqual([['correction.redo', expected]])
  })
}

for (const locale of ['en-US', 'zh-TW']) {
  test.describe(`${locale} 選填日期`, () => {
    test.use({ locale })
    test('學期區間固定顯示斜線，月曆可開且 Esc 保留設定視窗', async ({ page }) => {
      await enterDatePage(page)
      const root = await openFunction(page, 'settings', '村莊設定')
      const date = field(root, '期中 起')
      await expect(date).toHaveValue(shownDate(isoDate))
      for (const name of ['期中 起', '期中 迄', '期末 起', '期末 迄']) {
        await expect(field(root, name)).toHaveCSS('padding-right', '38px')
      }
      await date.press('ArrowDown')
      await expect(calendar(page).locator('[data-day="2026-12-20"]')).toBeFocused()
      await expect(date).toHaveAccessibleName('期中 起')
      await expect.poll(() => calendarCorners(calendar(page))).toEqual({ inside: true, corners: [true, true, true, true] })
      await page.keyboard.press('Escape')
      await expect(root).toBeVisible()
      await expect(date).toBeFocused()
    })
    test('記訂正期限以相同斜線寫法顯示', async ({ page }) => {
      await enterDatePage(page)
      const root = await openCorrection(page)
      const date = field(root, '期限（選填）')
      await date.fill(isoDate)
      await expect(date).toHaveValue(shownDate(isoDate))
    })
  })
}
