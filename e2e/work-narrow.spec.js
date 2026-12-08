import { seedDeliveryIssue } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'
import { saveTestPin } from './pin-fixture.js'
import { controlHitArea } from './appearance-hit-area.js'

// 平板維持三欄和單列頁首，手機一欄並把五顆按鈕移到更多功能。
const READY = '.ppt-app[data-app-status="ready"]'
const HEADER = '.ppt-work-topbar'
const CARD = '.ppt-work-topbar__card'
const BUTTONS = '.ppt-work-topbar__nav > button, .ppt-work-topbar__menu-toggle'
const PAGE = '.ppt-work-page'
const col = n => `${PAGE} > [data-ppt-work-col="${n}"]`

async function openWorkPage(page, width, height = 844) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./?demo=1')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.shell))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('[data-page="work"]')).toHaveCount(1)
  await saveTestPin(page)
  return pageErrors
}

const box = (page, selector) => page.locator(selector).first().evaluate(element => {
  const rect = element.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
})
const boxes = (page, selector) => page.locator(selector).evaluateAll(elements => elements.map(element => {
  const rect = element.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
}))

for (const width of [1000, 820, 390]) {
  test(`寬度 ${width}：三欄依核定方向和欄寬排列`, async ({ page }) => {
    await openWorkPage(page, width)
    const container = await box(page, PAGE)
    const [first, second, third] = await Promise.all([1, 2, 3].map(n => box(page, col(n))))
    expect(second.y).toBeGreaterThanOrEqual(first.bottom)
    expect(third.y).toBeGreaterThanOrEqual(second.bottom)
    for (const item of [first, second, third]) {
      expect(item.x).toBeCloseTo(container.x + 8, 1)
      expect(item.width).toBeCloseTo(container.width - 16, 1)
    }
  })
}

async function headerInner(page) {
  return page.locator(HEADER).evaluate(element => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const left = rect.x + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
    const right = rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
    return { left, right }
  })
}

for (const width of [1024, 820]) {
  test(`頁首（寬度 ${width}）：班級資訊與五顆圖示鈕及更多功能在同一列`, async ({ page }) => {
    await openWorkPage(page, width)
    const card = await box(page, CARD)
    const buttons = await boxes(page, BUTTONS)
    const inner = await headerInner(page)
    expect(buttons).toHaveLength(6)
    for (const button of buttons) {
      expect(button.y + button.height / 2).toBeCloseTo(card.y + card.height / 2, 1)
      expect(button.y).toBeCloseTo(buttons[0].y, 1)
      expect(button.height).toBe(40)
    }
    expect(buttons.at(-1).right).toBeCloseTo(inner.right, 1)
    expect(card.x).toBeCloseTo(inner.left, 1)
    expect((await box(page, HEADER)).height).toBe(64)
  })
}

test('頁首換行（寬度 390）：功能鈕移入更多功能，達成率獨立一列', async ({ page }) => {
  await openWorkPage(page, 390)
  const card = await box(page, CARD)
  const header = await box(page, HEADER)
  const menu = page.getByRole('button', { name: '更多功能' })
  const direct = page.locator(BUTTONS).filter({ visible: true })
  await expect(direct).toHaveText(['更多功能'])
  const menuBox = await menu.boundingBox()
  await menu.click()
  const menuPanel = page.locator('.ppt-work-topbar__menu')
  const choices = menuPanel.locator('button')
  await expect(choices).toHaveText(['任務總覽', '橘喵商店', '評語助手', '學生點收', '返回列表',
    '村莊歷史', '財富榜', '課堂法寶', '座位表', '小隊管理', '村莊設定'])
  const rows = await choices.all()
  const boxes = await Promise.all(rows.map(row => row.boundingBox()))
  const frame = await menuPanel.boundingBox()
  for (const [index, choice] of rows.entries()) {
    const target = await choice.evaluate(controlHitArea)
    const body = boxes[index]
    const previous = boxes[index - 1]
    const next = boxes[index + 1]
    const bottom = body.y + body.height
    const above = previous ? (body.y - previous.y - previous.height) / 2 : body.y - frame.y
    const below = next ? (next.y - bottom) / 2 : frame.y + frame.height - bottom
    // 基準可點範圍（12/8 晚修訂）：相鄰選單列最多各取一半間距。
    expect(body.height).toBe(40)
    expect(target.height).toBe(body.height + Math.min(2, above) + Math.min(2, below))
    expect(target.width).toBeGreaterThanOrEqual(44)
    await choice.click({ trial: true })
  }
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  expect(menuBox.x).toBeGreaterThanOrEqual(card.right)
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(header.right)
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(header.bottom)
  expect((await box(page, '.ppt-work-topbar__status')).y).toBeGreaterThanOrEqual(card.bottom)
  expect(card.right).toBeLessThanOrEqual(header.right)
})

async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

async function textBelow12(page) {
  return page.evaluate(() => {
    const small = []
    let checked = 0
    for (const root of document.querySelectorAll('.ppt-header, .ppt-pages')) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        if (!node.textContent.trim() || !node.parentElement.getClientRects().length) continue
        checked++
        const size = parseFloat(getComputedStyle(node.parentElement).fontSize)
        if (size < 12) small.push(`${node.textContent.trim()}：${size}px`)
      }
    }
    return { checked, small }
  })
}

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`寬度 ${width}：整頁沒有水平捲動（平常、有橫幅、視窗開著），工作畫面每段字不小於 12 像素`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, width)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    const text = await textBelow12(page)
    expect(text.checked).toBeGreaterThan(12)
    expect(text.small).toEqual([])
    await seedDeliveryIssue(page)
    await expect(page.locator('[data-banner="issue"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    if (width === 390) {
      await page.getByRole('button', { name: '更多功能' }).click()
      await page.locator('.ppt-work-topbar__menu button').first().click()
    } else await page.locator(BUTTONS).first().click()
    await expect(page.locator('[role="dialog"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '已解鎖', exact: true }).click()
    await expect(page.locator('.ppt-work-topbar').getByRole('button', { name: '已鎖上', exact: true })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect(pageErrors).toEqual([])
  })
}
