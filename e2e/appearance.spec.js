import { expect, test } from '@playwright/test'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'

async function enterWork(page) {
  await page.goto('./?demo=1')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(() => window.__pptTest.demoClass.enter({ today: true }))
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card')).not.toHaveCount(0)
}

async function openFunction(page, code, title) {
  const topbar = page.locator('.ppt-work-topbar')
  const trigger = topbar.locator(`[data-ppt-function="${code}"]:visible`)
  if (!(await trigger.count())) await topbar.getByRole('button', { name: '更多功能' }).click()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

for (const [width, height] of [[1830, 974], [1920, 1080]]) {
  test(`${width}×${height} 的廣場首屏有六隊且每隊一列四張學生卡`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await enterWork(page)
    const squads = page.locator('[data-ppt-squad]')
    await expect(squads).toHaveCount(6)
    const viewport = await page.locator('.ppt-work-col--plaza').boundingBox()
    for (const squad of await squads.all()) {
      const cards = squad.locator('.ppt-plaza-card')
      await expect(cards).toHaveCount(4)
      const boxes = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
      for (const box of boxes) {
        expect(box.y).toBeCloseTo(boxes[0].y, 0)
        expect(box.width).toBeGreaterThanOrEqual(104)
        expect(box.width).toBeLessThanOrEqual(112)
        expect(box.bottom).toBeLessThanOrEqual(Math.min(height, viewport.y + viewport.height))
      }
    }
  })

  test(`${width}×${height} 的 6×9 教室無捲動且學生資料完整`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await enterWork(page)
    const dialog = await openFunction(page, 'seating', '座位表')
    const columns = dialog.getByRole('spinbutton', { name: /列數/ })
    await columns.fill('9')
    await columns.press('Enter')
    await expect(dialog.locator('[data-seating-position]')).toHaveCount(54)
    const scroll = await dialog.locator('[data-seating-scroll]').evaluate(node => ({
      x: node.scrollWidth - node.clientWidth, y: node.scrollHeight - node.clientHeight,
    }))
    expect(scroll).toEqual({ x: 0, y: 0 })
    const students = dialog.locator('[data-kind="student"] [data-seating-position]')
    await expect(students).toHaveCount(18)
    await expect(students.locator('img')).toHaveCount(18)
    const seatSize = await students.first().locator('..').boundingBox()
    expect(seatSize.width).toBeGreaterThanOrEqual(width === 1830 ? 98 : 108)
    expect(seatSize.width).toBeLessThanOrEqual(width === 1830 ? 102 : 116)
    expect(await students.first().locator('img').evaluate(img => img.getBoundingClientRect().height)).toBe(width === 1830 ? 36 : 44)
    const clipped = await students.evaluateAll(cells => cells.flatMap(cell => {
      const bounds = cell.getBoundingClientRect()
      return [cell, ...cell.querySelectorAll('img, b, .ppt-seating__student-label, .ppt-seating__student-label > span')]
        .filter(node => {
          const part = node.getBoundingClientRect()
          return node.scrollHeight > node.clientHeight || part.top < bounds.top || part.bottom > bounds.bottom
        }).map(node => ({
          text: node.textContent, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
          top: node.getBoundingClientRect().top - bounds.top, bottom: bounds.bottom - node.getBoundingClientRect().bottom,
        }))
    }))
    expect(clipped).toEqual([])
  })
}

test('維護用代碼按需顯示，實際複製後兩秒回復按鈕文字', async ({ page, context }) => {
  await page.setViewportSize({ width: 1830, height: 974 })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await enterWork(page)
  const dialog = await openFunction(page, 'settings', '村莊設定')
  const code = dialog.getByText(DEMO_SCOPE.classId, { exact: true })
  const reveal = dialog.getByRole('button', { name: '顯示', exact: true })
  await expect(code).toBeHidden()
  await expect(reveal).toHaveAttribute('aria-expanded', 'false')
  await reveal.click()
  await expect(code).toBeVisible()
  const copy = dialog.getByRole('button', { name: '複製', exact: true })
  const hide = dialog.getByRole('button', { name: '收起', exact: true })
  await expect(hide).toBeVisible()
  await page.clock.install()
  await copy.click()
  await expect(dialog.getByRole('button', { name: '已複製', exact: true })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(DEMO_SCOPE.classId)
  await page.clock.fastForward(2000)
  await expect(copy).toBeVisible()
  await hide.click()
  await expect(code).toBeHidden()
  await expect(reveal).toBeVisible()
})
