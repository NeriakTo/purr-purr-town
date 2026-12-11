import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import { openClassroomPassport } from './classroom-fixture.js'
import { button, passport, tab } from './passport-fixture.js'

test.use({ deviceScaleFactor: 1, reducedMotion: 'reduce' })

for (const [width, height] of [[1920, 1080], [1830, 974], [1180, 820]]) {
  test(`${width}×${height} 護照編輯資料的按鈕與頭像符合外觀基準`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openClassroomPassport(page)
    await tab(page, '編輯資料').click()

    const dialog = passport(page)
    const changeAvatar = button(dialog, '更換頭像')
    const addRule = button(dialog, '新增規則')
    for (const action of [changeAvatar, addRule]) {
      await expect(action).toBeVisible()
      expect.soft(await action.evaluate(node => node.matches('.ppt-look-btn')), await action.innerText()).toBe(true)
      expect.soft(await action.evaluate(node => node.getBoundingClientRect().height), await action.innerText()).toBe(36)
    }
    expect.soft(await changeAvatar.or(addRule).evaluateAll(undersizedControls)).toEqual([])

    const image = dialog.locator('[aria-label="目前頭像"] img')
    await expect(image).toBeVisible()
    const preview = await image.evaluate(async node => {
      await node.decode()
      const ring = node.closest('.ppt-avatar').parentElement
      const style = getComputedStyle(ring)
      const expected = document.createElement('span')
      expected.style.backgroundColor = 'color-mix(in srgb, var(--ppt-look-flag-a) 18%, var(--ppt-look-card))'
      ring.append(expected)
      const squadColor = getComputedStyle(expected).backgroundColor
      expected.remove()
      const outer = ring.getBoundingClientRect()
      const inner = node.getBoundingClientRect()
      return {
        ringSize: [outer.width, outer.height], ringRadius: style.borderRadius,
        ringColor: style.backgroundColor, squadColor,
        imageSize: [inner.width, inner.height], imageRadius: getComputedStyle(node).borderRadius,
        source: node.currentSrc, naturalWidth: node.naturalWidth,
      }
    })
    expect.soft(preview.ringSize).toEqual([48, 48])
    expect.soft(preview.ringRadius).toBe('50%')
    expect.soft(preview.ringColor).toBe(preview.squadColor)
    expect.soft(preview.imageSize).toEqual([44, 44])
    expect.soft(preview.imageRadius).toBe('50%')
    expect.soft(preview.source).toMatch(/-80-[^/]+\.webp$/)
    expect.soft(preview.naturalWidth).toBe(80)
  })
}
