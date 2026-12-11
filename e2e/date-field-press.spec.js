import { expect, test } from '@playwright/test'
import {
  button, calendar, dialog, enterDatePage, enterPublish, field, isoDate, openPublish, shownDate,
} from './date-field-fixture.js'

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

async function simulateUnfocusedButtonPress(page) {
  await page.evaluate(() => {
    window.addEventListener('mousedown', event => {
      const pressed = event.target.closest('.ppt-date-calendar button')
      if (!pressed || event.defaultPrevented || document.activeElement === pressed) return
      event.preventDefault()
      document.activeElement?.blur()
    })
  })
}

const day = (popup, date) => popup.locator(`[data-day="${date}"]`)

async function publishDate(page) {
  await page.clock.setFixedTime(new Date('2026-12-11T02:00:00Z'))
  await enterPublish(page)
  const date = field(await openPublish(page), '截止日')
  await date.fill(isoDate)
  await date.click()
  await expect(date).toBeFocused()
  return date
}

test('今天與選中日期保留滑鼠移入前的外觀，一般日期變灰底', async ({ page }) => {
  const date = await publishDate(page)
  const popup = calendar(page)
  await day(popup, '2026-12-21').click()
  await date.click()
  const readStyle = mark => mark.evaluate(node => {
    const { backgroundColor, color, boxShadow, fontWeight } = getComputedStyle(node)
    return { backgroundColor, color, boxShadow, fontWeight }
  })
  for (const [label, selector] of [['今天', '[data-today]'], ['選中', '[aria-pressed="true"]']]) {
    const mark = popup.locator(selector).locator('span')
    const before = await readStyle(mark)
    await mark.hover()
    expect.soft(await readStyle(mark), label).toEqual(before)
  }
  const ordinary = day(popup, '2026-12-22').locator('span')
  const hoverColor = await ordinary.evaluate(node => {
    const probe = document.createElement('span')
    probe.style.backgroundColor = 'var(--ppt-look-gray-tint)'
    node.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  })
  await ordinary.hover()
  await expect(ordinary).toHaveCSS('background-color', hoverColor)
})

for (const simulate of [true, false]) {
  test.describe(simulate ? '模擬 Safari 按下按鈕不搬焦點' : '原生 Chromium', () => {
    test('發布截止日用滑鼠換月、選日並回到文字框', async ({ page }) => {
      const date = await publishDate(page)
      const popup = calendar(page)
      if (simulate) await simulateUnfocusedButtonPress(page)
      await expect(popup).toHaveAccessibleName('2026 年 12 月')
      const nextMonth = button(popup, '下個月')
      await nextMonth.click()
      await expect(popup).toHaveAccessibleName('2027 年 1 月')
      await expect(nextMonth).toBeFocused()
      const selected = '2027-01-15'
      await day(popup, selected).click()
      await expect(date).toHaveValue(shownDate(selected))
      await expect(popup).toHaveCount(0)
      await expect(date).toBeFocused()
    })

    test('記訂正用鍵盤開月曆，按下個月後 Escape 只關月曆', async ({ page }) => {
      await enterDatePage(page)
      await button(page.locator('.ppt-today-card').filter({ hasText: '合成國語作業' }), '更多').click()
      await page.getByRole('menuitem', { name: '標記要訂正', exact: true }).click()
      const root = dialog(page, '標記要訂正')
      const date = field(root, '期限（選填）')
      const popup = calendar(page)
      await date.press('ArrowDown')
      await expect(day(popup, '2026-12-11')).toBeFocused()
      if (simulate) await simulateUnfocusedButtonPress(page)
      const nextMonth = button(popup, '下個月')
      await nextMonth.click()
      await expect(popup).toHaveAccessibleName('2027 年 1 月')
      await expect(nextMonth).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(popup).toHaveCount(0)
      await expect(root).toBeVisible()
      await expect(date).toBeFocused()
    })

    test('點月份標題保留月曆與文字框焦點', async ({ page }) => {
      const date = await publishDate(page)
      const popup = calendar(page)
      if (simulate) await simulateUnfocusedButtonPress(page)
      await popup.getByText('2026 年 12 月', { exact: true }).click()
      await expect(popup).toBeVisible()
      await expect(date).toBeFocused()
    })
  })
}
