import { expect, test } from '@playwright/test'

const trigger = page => page.locator('[data-ppt-bell-slot] > .ppt-bell__trigger')
const panel = page => page.getByRole('region', { name: '通知', exact: true })
const status = page => page.locator('.ppt-band [data-sync-kind]')
const ready = page => page.locator('.ppt-class-name')

async function navigate(page, name) {
  await page.evaluate(name => window.__pptTest.shell.navigate(name), name)
  await expect(page.locator('[data-page="' + name + '"]')).toBeVisible()
}

async function open(page, name, width = 1180, height = 820) {
  await page.setViewportSize({ width, height })
  await page.goto('./?demo=1')
  await expect(ready(page)).toHaveText('測試班')
  await expect(status(page)).toBeVisible()
  await navigate(page, name)
}

async function seed(page, sample) {
  await page.evaluate(sample => window.__pptTest.bell.seed(sample), sample)
}

async function openBell(page) {
  await trigger(page).click()
  await expect(panel(page)).toBeVisible()
}

for (const name of ['work', 'map']) {
  for (const [width, height] of [[1180, 820], [1440, 900], [820, 1180], [390, 844]]) {
    test(`${name} ${width}：44 方形、徽章與位置無關，清單符合錨點與寬度`, async ({ page }, info) => {
      await open(page, name, width, height)
      const seen = []
      for (const [student, badge] of [[0, ''], [2, '2'], [100, '99+']]) {
        await seed(page, { student })
        await expect(trigger(page)).toHaveAccessibleName(student ? `通知，${student} 件要處理` : '通知，目前沒有要處理的事')
        await expect(trigger(page)).toHaveText(badge)
        const button = await trigger(page).boundingBox()
        const sync = await status(page).boundingBox()
        expect([button.width, button.height, button.x - sync.x - sync.width, button.y - sync.y]).toEqual([44, 44, 6, 0])
        const date = name === 'map' ? page.locator('.ppt-map-topbar time') : page.locator('.ppt-journal time')
        await expect(date).toBeVisible()
        if (name === 'work') await expect(page.locator('.ppt-work-topbar__nav > button')).toHaveCount(11)
        await openBell(page)
        await expect(panel(page)).toHaveAttribute('id', await trigger(page).getAttribute('aria-controls'))
        await expect(panel(page)).toHaveText(student ? `學生點收 ${student} 則等你確認去確認` : '目前沒有要處理的事')
        const popup = await panel(page).boundingBox()
        expect(popup.width).toBe(width === 390 ? 358 : 360)
        const header = await page.locator('.ppt-header').boundingBox()
        if (width === 390) expect([popup.x, popup.y]).toEqual([16, header.y + header.height])
        else expect(popup.y).toBe(button.y + button.height + 6)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        seen.push({ student, button, sync, popup, header })
        await page.screenshot({ path: info.outputPath(`${name}-${width}-${student}.png`) })
        await trigger(page).click()
        await expect(panel(page)).toBeHidden()
      }
      expect(seen[0].button).toEqual(seen[1].button)
      expect(seen[1].button).toEqual(seen[2].button)
      await info.attach('頁首與鈴鐺量測', { body: JSON.stringify(seen, null, 2), contentType: 'application/json' })
    })
  }

  test(`${name}：Enter、空白、Esc、Tab、點外還焦與共用視窗優先`, async ({ page }) => {
    await open(page, name)
    await seed(page, { student: 2 })
    const bell = trigger(page)
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
    await bell.focus()
    await page.keyboard.press('Enter')
    await expect(bell).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Tab')
    await expect(panel(page).getByRole('button', { name: '去確認' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel(page)).toBeHidden()
    await expect(bell).toBeFocused()
    await page.keyboard.press('Space')
    await expect(panel(page)).toBeVisible()
    await page.keyboard.press('Space')
    await expect(panel(page)).toBeHidden()
    await expect(bell).toBeFocused()
    await openBell(page)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(panel(page).getByRole('button')).not.toBeFocused()
    await expect(panel(page)).toBeVisible()
    await page.mouse.click(5, 5)
    await expect(panel(page)).toBeHidden()
    await openBell(page)
    await page.evaluate(() => window.__pptTest.shell.openTestDialog())
    const dialog = page.getByRole('dialog', { name: '測試視窗' })
    await expect(dialog).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(panel(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(bell).toBeFocused()
  })
}
