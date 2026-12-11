import { expect, test } from '@playwright/test'
import { button, enterCorrectionCheckin, openCorrection, seat, todayCard } from './correction-checkin-fixture.js'

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

for (const [width, height] of [[1920, 1080], [1830, 974], [1180, 820], [390, 844]]) {
  test(width + ' 寬記訂正的視窗、可選格及停用格', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await enterCorrectionCheckin(page, {
      counts: { on_time: 24 }, homeBefore: [21], rounds: [5],
      marks: { 7: 'exempt', 14: 'missing', 15: 'exempt', 22: 'pending' },
    })
    const dialog = await openCorrection(page)
    const submit = button(dialog, '送出 21 人')
    await expect(submit).toBeEnabled()
    await expect(dialog).toHaveClass(/\bppt-look-dialog-frame\b/)
    await expect(dialog.locator('..')).toHaveClass(/\bppt-look-dialog-scrim\b/)
    await expect(dialog).toHaveCSS('width', width === 390 ? '390px' : '520px')
    if (width === 390) await expect(dialog).toHaveCSS('height', '844px')
    await expect(dialog.locator('.ppt-dialog__header')).toHaveCSS('height', '72px')
    await expect(dialog.locator('.ppt-dialog__header')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await expect(submit).toBeInViewport({ ratio: 1 })
    expect(await dialog.evaluate(node => [node, document.documentElement]
      .map(element => element.scrollWidth - element.clientWidth))).toEqual([0, 0])

    const selected = seat(dialog, 1)
    await expect(selected).toHaveCSS('background-color', 'rgb(234, 246, 238)')
    await expect(selected).toHaveCSS('border-top', '2px solid rgb(47, 125, 82)')
    await expect(selected).toHaveCSS('height', '52px')
    const tick = selected.locator('.ppt-look-sel-check')
    await expect(tick).toHaveCSS('width', '16px')
    await expect(tick).toHaveCSS('height', '16px')
    expect(await selected.evaluate(node => getComputedStyle(node, '::after').transform)).toBe('none')

    const disabled = seat(dialog, 5)
    await expect(disabled).toHaveCSS('background-color', 'rgb(247, 243, 236)')
    await expect(disabled).toHaveCSS('border-top', '1px dashed rgb(220, 211, 196)')
    await expect(disabled).toHaveCSS('opacity', '1')
    await expect(disabled.getByText('訂正中', { exact: true })).toHaveCSS('font-size', '12px')
    await expect(disabled.getByText('訂正中', { exact: true })).toHaveCSS('font-weight', '600')
    const flag = seat(dialog, 14).getByText('未交', { exact: true })
    await expect(flag).toHaveCSS('font-size', '12px')
    await expect(flag).toHaveCSS('font-weight', '700')
    await expect(flag).toHaveCSS('color', 'rgb(185, 56, 58)')
    if (width !== 390) {
      const tops = await dialog.locator('.ppt-correction-seats button').evaluateAll(nodes =>
        nodes.slice(0, 5).map(node => node.getBoundingClientRect().top))
      expect(tops.slice(0, 4)).toEqual(Array(4).fill(tops[0]))
      expect(tops[4]).toBeGreaterThan(tops[0])
    } else {
      await selected.click()
      await expect(button(dialog, '送出 20 人')).toBeInViewport({ ratio: 1 })
    }
  })
}

const roundStyle = {
  '.ppt-correction-round-form': { display: 'grid', gap: '12px', fontSize: '14px', color: 'rgb(63, 74, 82)' },
  '.ppt-dialog__header': { height: '65px', padding: '10px 10px 10px 20px',
    color: 'rgb(23, 86, 125)', backgroundColor: 'rgb(230, 241, 247)' },
  '[data-date-field] input': { height: '44px', padding: '0px 10px', fontSize: '14px', fontWeight: '400',
    borderRadius: '10px', backgroundColor: 'rgb(255, 255, 255)' },
  'button[type="submit"]': { height: '44px', fontSize: '15px', fontWeight: '700',
    borderRadius: '9px', color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(31, 111, 159)' },
}

test('退回重訂的表單、標頭、日期框及送出按鈕沿用原樣式', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await enterCorrectionCheckin(page, { rounds: [7] })
  await button(todayCard(page), '更多').click()
  await page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true }).click()
  await button(page.locator('.ppt-correction-tracking'), /更多.*07.*第 1 輪/).click()
  await page.getByRole('menuitem', { name: '退回重訂', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '退回重訂', exact: true })
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate((node, measured) => Object.fromEntries(Object.entries(measured).map(([selector, fields]) => {
    const style = getComputedStyle(node.querySelector(selector))
    return [selector, Object.fromEntries(Object.keys(fields).map(key => [key, style[key]]))]
  })), roundStyle)).toEqual(roundStyle)
})
