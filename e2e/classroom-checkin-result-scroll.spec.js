import { expect, test } from '@playwright/test'
import { assignment, startCheckin } from './classroom-fixture.js'
import { studentIdOf } from './passport-fixture.js'

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

for (const [width, height] of [[1920, 1080], [1830, 974], [1180, 820], [820, 1180]]) {
  test(`${width}×${height} 點收結果捲到底，第 25 張卡完整可點`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const taskId = await startCheckin(page)
    await page.getByRole('button', { name: '離開', exact: true }).click()
    await page.evaluate(data => window.__pptTest.checkinResult.show(data), { taskId, title: assignment, count: 20 })
    const column = page.locator('.ppt-work-col--plaza')
    await expect(column.locator('.ppt-checkin-result')).toBeVisible()
    const card = column.locator(`.ppt-plaza-card--result[data-ppt-student="${studentIdOf(25)}"]`)
    const bounds = await card.evaluate(node => {
      const panelScroll = node.closest('.ppt-plaza__scroll')
      const work = node.closest('.ppt-work-page')
      const pageScrolls = getComputedStyle(work).flexDirection === 'column'
      const scroll = pageScrolls ? document.scrollingElement : panelScroll
      scroll.scrollTop = scroll.scrollHeight
      const { top, bottom, left, width, height } = node.getBoundingClientRect()
      const result = node.closest('.ppt-plaza').querySelector('.ppt-checkin-result').getBoundingClientRect()
      const scrollport = pageScrolls ? { top: 0, bottom: innerHeight } : panelScroll.getBoundingClientRect()
      const hit = document.elementFromPoint(left + width / 2, top + height / 2)
      return {
        toEnd: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
        belowTop: top - Math.max(0, scrollport.top),
        aboveResult: Math.min(result.top, scrollport.bottom) - bottom,
        centerHitsCard: node.contains(hit),
      }
    })
    expect.soft(bounds.toEnd, '捲動區已到底').toBeLessThanOrEqual(1)
    expect.soft(bounds.belowTop, '卡片上緣在可見範圍內').toBeGreaterThanOrEqual(0)
    expect.soft(bounds.aboveResult, '卡片下緣在結果列與捲動邊界之上').toBeGreaterThanOrEqual(0)
    expect(bounds.centerHitsCard, '卡片中心點命中該卡').toBe(true)
  })
}
