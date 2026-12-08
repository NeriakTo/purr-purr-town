import { seedDeliveryIssue } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'

// 工作畫面的骨架：三欄、面板外觀、欄內捲動區與米白背景。
// 狀態一律經測試入口（window.__pptTest）帶入；欄裡的內容由測試自己塞進欄框（之後各欄的包才放真的內容）。
const READY = '.ppt-app[data-app-status="ready"]'
const PAGE = '.ppt-work-page'
const COLS = `${PAGE} > .ppt-work-col`
const col = n => `${PAGE} > [data-ppt-work-col="${n}"]`

async function openWorkPage(page, width, height = 900) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.shell))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('[data-page="work"]')).toHaveCount(1)
  return pageErrors
}

const box = (page, selector) => page.locator(selector).first().evaluate(element => {
  const rect = element.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
})

function resolveVars(page, pairs) {
  return page.evaluate(entries => {
    const probe = document.createElement('div')
    document.body.append(probe)
    const out = {}
    for (const [property, value] of entries) {
      probe.style.cssText = `border-style: solid; border-width: 1px; ${property}: ${value}`
      out[`${property}|${value}`] = getComputedStyle(probe).getPropertyValue(property)
    }
    probe.remove()
    return out
  }, pairs)
}

const computed = (page, selector, properties, pseudo = null) => page.locator(selector).first().evaluate((element, [names, which]) => {
  const style = getComputedStyle(element, which)
  return Object.fromEntries(names.map(name => [name, style.getPropertyValue(name)]))
}, [properties, pseudo])

for (const [width, left, middle] of [[1440, 260, 280], [1180, 220, 240], [1024, 220, 240]]) {
  test(`三欄（寬度 ${width}）：欄寬 ${left}、${middle}、其餘，欄距 16；欄的外觀是指定變數的值，欄頂細帶高 6、不能點、沒有字`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, width)
    await expect(page.locator(COLS)).toHaveCount(3)
    const [first, second, third] = await Promise.all([1, 2, 3].map(n => box(page, col(n))))
    const container = await box(page, PAGE)
    const [leftWidth, middleWidth, gap, gutter] = width < 1280 ? [250, 290, 12, 16] : [290, 330, 16, 20]
    expect(first.width).toBeCloseTo(leftWidth, 1)
    expect(second.width).toBeCloseTo(middleWidth, 1)
    expect(second.x - first.right).toBeCloseTo(gap, 1)
    expect(third.x - second.right).toBeCloseTo(gap, 1)
    expect(third.width).toBeCloseTo(container.width - leftWidth - middleWidth - 2 * (gap + gutter), 1)
    expect(third.right).toBeCloseTo(container.right - gutter, 1)
    for (const item of [first, second, third]) expect(item.y).toBeCloseTo(first.y, 1)

    const expected = {
      'background-color': 'var(--ppt-look-card)', 'border-top-left-radius': '16px', 'box-shadow': 'var(--ppt-look-shadow-2)',
    }
    const resolved = await resolveVars(page, [['background-color', expected['background-color']], ['box-shadow', expected['box-shadow']]])
    for (const selector of ['.ppt-journal', '.ppt-board', col(2), '.ppt-plaza']) {
      const actual = await computed(page, selector, Object.keys(expected))
      for (const [property, value] of Object.entries(expected)) {
        expect(actual[property], selector + ' 的 ' + property).toBe(resolved[property + '|' + value] ?? value)
      }
      expect((await computed(page, selector, ['content'], '::before')).content).toBe('none')
    }
    // 三欄都已放入各自的內容，由各自的測試負責；欄框不另外命名成區域。
    expect(await page.locator(col(1)).evaluate(element => ({ role: element.getAttribute('role'), label: element.getAttribute('aria-label') }))).toEqual({ role: null, label: null })
    expect(await page.locator(col(2)).evaluate(element => ({ role: element.getAttribute('role'), label: element.getAttribute('aria-label') }))).toEqual({ role: null, label: null })
    expect(await page.locator(col(3)).evaluate(element => ({ role: element.getAttribute('role'), label: element.getAttribute('aria-label') }))).toEqual({ role: null, label: null })
    await expect(page.getByRole('region', { name: '工作畫面' })).toHaveCount(1)
    expect(pageErrors).toEqual([])
  })
}

for (const [width, height] of [[1180, 820], [1440, 900]]) {
  test(`左兩欄固定（${width}×${height}）：村民廣場很長時往下捲 1500，第一、二欄離視窗頂 16、整欄在視窗內；捲到最底仍在視窗內`, async ({ page }) => {
    await openWorkPage(page, width, height)
    const scroller = page.locator('.ppt-plaza__scroll')
    const before = await Promise.all([1, 2].map(n => box(page, col(n))))
    expect((await box(page, PAGE)).height).toBe(height - (width < 1280 ? 76 : 88))
    await scroller.evaluate(area => { area.scrollTop = area.scrollHeight })
    expect(await scroller.evaluate(area => area.scrollTop)).toBeGreaterThan(0)
    expect(await Promise.all([1, 2].map(n => box(page, col(n))))).toEqual(before)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    for (const rect of before) {
      expect(rect.y).toBeGreaterThanOrEqual(0)
      expect(rect.bottom).toBeLessThanOrEqual(height)
    }
  })

  test(`欄內捲動區（${width}×${height}）：往下捲 1500 後第二欄放一段 2000 高的內容，欄的下緣不超出視窗、捲動區捲得到底`, async ({ page }) => {
    await openWorkPage(page, width, height)
    await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks(Array.from({ length: 20 }, () => ({}))))
    const area = page.locator('.ppt-today__list')
    await expect(area.locator('li')).toHaveCount(20)
    const scrolled = await area.evaluate(list => {
      list.scrollTop = list.scrollHeight
      return { top: list.scrollTop, max: list.scrollHeight - list.clientHeight, overflowY: getComputedStyle(list).overflowY }
    })
    expect(scrolled.overflowY).toBe('auto')
    expect(scrolled.max).toBeGreaterThan(0)
    expect(scrolled.top).toBeCloseTo(scrolled.max, 0)
    const rect = await box(page, col(2))
    expect(rect.y).toBeGreaterThanOrEqual(0)
    expect(rect.bottom).toBeLessThanOrEqual(height)
    expect((await area.locator('li').last().boundingBox()).y).toBeLessThan(rect.bottom)
    await expect(area.locator('li').last()).toBeInViewport()
  })
}

test('欄框不裁掉比欄寬的浮層：第一欄塞一個寬 400 的絕對定位元素，整個看得到、蓋在第二欄上面', async ({ page }) => {
  await openWorkPage(page, 1180, 820)
  await page.getByRole('button', { name: '展開月曆', exact: true }).click()
  const popup = page.getByRole('dialog', { name: '月曆', exact: true })
  const popover = await popup.boundingBox()
  const second = await box(page, col(2))
  expect(popover.width).toBe(340)
  expect(popover.x + popover.width).toBeGreaterThan(second.x)
  expect(popover.y).toBeGreaterThan(second.y)
  expect(popover.y + popover.height).toBeLessThan(second.bottom)
  for (const n of [1, 2, 3]) expect(await computed(page, col(n), ['overflow-x', 'overflow-y'])).toEqual({ 'overflow-x': 'visible', 'overflow-y': 'visible' })
  const hit = await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('.ppt-journal__calendar')),
    [second.x + (popover.x + popover.width - second.x) / 2, popover.y + popover.height / 2])
  expect(hit).toBe(true)
})

test('寬度 1000：左兩欄不固定', async ({ page }) => {
  await openWorkPage(page, 1000)
  for (const n of [1, 2]) expect((await computed(page, col(n), ['position'])).position).not.toBe('sticky')
})

// 基準（整合 branch b25d87f，這一包之前）同一個狀態量到的小鎮地圖頁背景：外殼透明、body 是淺海色。
const BASELINE_MAP_BACKGROUND = {
  shell: { 'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none', 'background-size': 'auto', 'background-repeat': 'repeat', 'background-position': '0% 0%' },
  body: { 'background-color': 'rgb(220, 239, 247)', 'background-image': 'none', 'background-size': 'auto', 'background-repeat': 'repeat', 'background-position': '0% 0%' },
}
const BACKGROUND = ['background-color', 'background-image', 'background-size', 'background-repeat', 'background-position']

for (const width of [1440, 1180, 390]) {
  test(`冰藍外圍（寬度 ${width}）：工作畫面時外殼是冰藍切面（橫幅區與頁首區後面也是），切回地圖頁和基準逐值相同`, async ({ page }) => {
    await openWorkPage(page, width)
    await seedDeliveryIssue(page)
    await expect(page.locator('[data-banner="issue"]')).toHaveCount(1)
    const shell = await computed(page, '.ppt-shell', BACKGROUND)
    expect(shell['background-color']).toBe('rgb(251, 248, 243)')
    expect(shell['background-image']).toBe('none')
    for (const selector of ['.ppt-banners', '.ppt-header', '.ppt-pages', '.ppt-page']) {
      expect(await computed(page, selector, ['background-color', 'background-image']), selector).toEqual({ 'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none' })
    }
    const shellBox = await box(page, '.ppt-shell')
    for (const selector of ['.ppt-banners', '.ppt-header']) {
      const inner = await box(page, selector)
      expect(inner.y, selector).toBeGreaterThanOrEqual(shellBox.y)
      expect(inner.bottom, selector).toBeLessThanOrEqual(shellBox.bottom)
    }

    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    await expect(page.locator('[data-page="map"]')).toHaveCount(1)
    expect(await computed(page, '.ppt-shell', BACKGROUND)).toEqual(BASELINE_MAP_BACKGROUND.shell)
    expect(await computed(page, 'body', BACKGROUND)).toEqual(BASELINE_MAP_BACKGROUND.body)
  })
}
