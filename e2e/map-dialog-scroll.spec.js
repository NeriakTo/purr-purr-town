import { seedDeliveryIssue } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'

const AREA = '.ppt-map-area'
const ISLAND = `${AREA} > canvas`

test.use({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

test.describe('開關地圖功能視窗時保留版面', () => {
  for (const [label, gutter] of [['佔位捲軸', 17], ['無佔位捲軸', 0]]) {
    test(label, async ({ page }, info) => {
      // Chromium 預設可能使用浮動捲軸。用 CSS 指定捲軸寬度，進班後量實際佔位。
      await page.addInitScript(px => {
        const style = document.createElement('style')
        style.textContent = '::-webkit-scrollbar { width: ' + px + 'px }'
        document.addEventListener('DOMContentLoaded', () => document.head.append(style))
      }, gutter)
      await page.goto('./')
      await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
      await page.evaluate(() => window.__pptTest.mapPage.selectLiveIsland())
      await page.evaluate(() => window.__pptTest.demoClass.enter())
      await seedDeliveryIssue(page)
      await expect(page.locator('[data-banner="issue"]')).toBeVisible()
      const canvas = page.locator(ISLAND)
      await expect(canvas).toHaveCount(1)

      const measure = () => canvas.evaluate(node => {
        // ResizeObserver 在第一個動畫影格執行，讓它有機會觸發下一個繪製影格。
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
          const area = node.parentElement.getBoundingClientRect()
          resolve({
            body: document.body.getBoundingClientRect().width,
            area: [area.x, area.y, area.width, area.height],
            buffer: [node.width, node.height],
          })
        })))
      })
      const scrollY = () => page.evaluate(() => window.scrollY)
      expect(await page.evaluate(() => innerWidth - document.documentElement.clientWidth)).toBe(gutter)
      // 新橫幅下可捲距很短，先用同步定位確認有捲距，避免開窗前還有滾輪事件在排隊。
      await page.evaluate(() => window.scrollTo({ top: 100, behavior: 'instant' }))
      await expect.poll(scrollY).toBeGreaterThan(0)
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      const before = await measure()
      await canvas.evaluate(node => {
        window.islandResets = []
        new MutationObserver(records => {
          window.islandResets.push(...records.map(record => record.attributeName))
        }).observe(node, { attributes: true, attributeFilter: ['width', 'height'] })
      })

      await page.locator(AREA).getByRole('button', { name: '任務總覽' }).click()
      const dialog = page.getByRole('dialog', { name: '任務總覽' })
      await expect(dialog).toBeVisible()
      const open = await measure()
      await page.mouse.move(5, 500)
      await page.mouse.wheel(0, 100)
      await measure()
      const lockedScrollY = await scrollY()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      const closed = await measure()
      const resets = await page.evaluate(() => window.islandResets)
      await info.attach('開關視窗量測', {
        body: JSON.stringify({ gutter, before, open, closed, lockedScrollY, resets }, null, 2),
        contentType: 'application/json',
      })
      expect(open).toEqual(before)
      expect(closed).toEqual(before)
      expect(resets).toEqual([])
      expect(lockedScrollY).toBe(0)
      await page.mouse.wheel(0, 100)
      await expect.poll(scrollY).toBeGreaterThan(0)
    })
  }
})
