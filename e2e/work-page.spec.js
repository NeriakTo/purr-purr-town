import { expect, test } from '@playwright/test'

// 工作畫面的骨架：三欄的寬度與外觀、欄頂切面細帶、四個掛載點、左兩欄固定與欄內捲動區、冰藍外圍。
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
    expect(first.width).toBeCloseTo(left, 1)
    expect(second.width).toBeCloseTo(middle, 1)
    expect(second.x - first.right).toBeCloseTo(16, 1)
    expect(third.x - second.right).toBeCloseTo(16, 1)
    expect(third.width).toBeCloseTo(container.width - left - middle - 32, 1)
    expect(third.right).toBeCloseTo(container.right, 1)
    for (const item of [first, second, third]) expect(item.y).toBeCloseTo(first.y, 1)

    const expected = {
      'background-color': 'var(--ppt-card)', 'border-top-color': 'var(--ppt-v4-line)', 'border-top-width': '1px',
      'border-top-left-radius': 'var(--ppt-v4-r-col)', 'box-shadow': 'var(--ppt-v4-sh-col)',
    }
    const resolved = await resolveVars(page, [
      ...Object.entries(expected).filter(([, value]) => value.startsWith('var(')),
      ['background-image', 'var(--ppt-v4-col-strip-image)'], ['background-size', 'var(--ppt-v4-col-strip-size)'],
      ['border-top-left-radius', 'calc(var(--ppt-v4-r-col) - 1px)'],
    ])
    for (const n of [1, 2, 3]) {
      const actual = await computed(page, col(n), Object.keys(expected))
      for (const [property, value] of Object.entries(expected)) {
        const want = value.startsWith('var(') ? resolved[`${property}|${value}`] : value
        expect(actual[property], `第 ${n} 欄的 ${property}`).toBe(want)
      }
      const strip = await computed(page, col(n), ['content', 'position', 'height', 'top', 'left', 'right', 'background-image', 'background-size',
        'background-repeat', 'border-top-left-radius', 'border-top-right-radius', 'pointer-events'], '::before')
      expect(strip, `第 ${n} 欄的細帶`).toEqual({
        content: '""', position: 'absolute', height: '6px', top: '0px', left: '0px', right: '0px',
        'background-image': resolved['background-image|var(--ppt-v4-col-strip-image)'],
        'background-size': resolved['background-size|var(--ppt-v4-col-strip-size)'],
        'background-repeat': 'repeat-x',
        'border-top-left-radius': resolved['border-top-left-radius|calc(var(--ppt-v4-r-col) - 1px)'],
        'border-top-right-radius': resolved['border-top-left-radius|calc(var(--ppt-v4-r-col) - 1px)'],
        'pointer-events': 'none',
      })
    }
    // 第一欄的掛載點還是空的：欄框沒有字、沒有可點的東西；第二欄放今日任務、第三欄放村民廣場（內容由各自的測試負責）。三欄都不另外命名成區域
    for (const n of [1]) {
      expect(await page.locator(col(n)).evaluate(element => ({
        text: element.textContent, children: element.children.length, role: element.getAttribute('role'), label: element.getAttribute('aria-label'),
      }))).toEqual({ text: '', children: 0, role: null, label: null })
    }
    expect(await page.locator(col(2)).evaluate(element => ({ role: element.getAttribute('role'), label: element.getAttribute('aria-label') }))).toEqual({ role: null, label: null })
    expect(await page.locator(col(3)).evaluate(element => ({ role: element.getAttribute('role'), label: element.getAttribute('aria-label') }))).toEqual({ role: null, label: null })
    await expect(page.getByRole('region', { name: '工作畫面' })).toHaveCount(1)
    expect(pageErrors).toEqual([])
  })
}

// 往欄框裡塞一個元素（之後各欄的包放進去的內容就在這個位置）。
function stuff(page, n, cssText, className = '') {
  return page.locator(col(n)).evaluate((element, [style, name]) => {
    const child = document.createElement('div')
    child.dataset.testStuff = ''
    if (name) child.className = name
    child.style.cssText = style
    element.append(child)
  }, [cssText, className])
}

for (const [width, height] of [[1180, 820], [1440, 900]]) {
  test(`左兩欄固定（${width}×${height}）：村民廣場很長時往下捲 1500，第一、二欄離視窗頂 16、整欄在視窗內；捲到最底仍在視窗內`, async ({ page }) => {
    await openWorkPage(page, width, height)
    await stuff(page, 3, 'height:3000px')
    for (const n of [1, 2]) expect(await computed(page, col(n), ['position', 'top'])).toEqual({ position: 'sticky', top: '16px' })
    await page.evaluate(() => window.scrollTo(0, 1500))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1500)
    for (const n of [1, 2]) {
      const rect = await box(page, col(n))
      expect(Math.abs(rect.y - 16), `第 ${n} 欄上緣`).toBeLessThanOrEqual(1)
      expect(rect.bottom, `第 ${n} 欄下緣`).toBeLessThanOrEqual(height)
    }
    expect((await box(page, col(3))).y, '第三欄跟著捲').toBeLessThan(0)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    for (const n of [1, 2]) {
      const rect = await box(page, col(n))
      expect(rect.y, `捲到最底，第 ${n} 欄上緣`).toBeGreaterThanOrEqual(0)
      expect(rect.y, `捲到最底，第 ${n} 欄上緣`).toBeLessThan(height)
    }
  })

  test(`欄內捲動區（${width}×${height}）：往下捲 1500 後第二欄放一段 2000 高的內容，欄的下緣不超出視窗、捲動區捲得到底`, async ({ page }) => {
    await openWorkPage(page, width, height)
    await stuff(page, 3, 'height:3000px')
    await page.evaluate(() => window.scrollTo(0, 1500))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1500)
    await page.locator(col(2)).evaluate(element => {
      const area = document.createElement('div')
      area.className = 'ppt-work-scroll'
      area.dataset.testScroll = ''
      const content = document.createElement('div')
      content.style.height = '2000px'
      area.append(content)
      element.append(area)
    })
    const rect = await box(page, col(2))
    expect(Math.abs(rect.y - 16), '第二欄上緣').toBeLessThanOrEqual(1)
    expect(rect.bottom, '第二欄下緣').toBeLessThanOrEqual(height)
    expect(rect.height, '欄高到視窗高扣掉上下各 16').toBeLessThanOrEqual(height - 32 + 1)
    const scrolled = await page.locator('[data-test-scroll]').evaluate(area => {
      area.scrollTop = area.scrollHeight
      return { top: area.scrollTop, max: area.scrollHeight - area.clientHeight, overflowY: getComputedStyle(area).overflowY }
    })
    expect(scrolled.overflowY).toBe('auto')
    expect(scrolled.max).toBeGreaterThan(0)
    expect(scrolled.top).toBe(scrolled.max)
    const last = await page.locator('[data-test-scroll] > div').evaluate(element => element.getBoundingClientRect().bottom)
    expect(last, '捲到底時內容最下緣在欄裡').toBeLessThanOrEqual(rect.bottom)
  })
}

test('欄框不裁掉比欄寬的浮層：第一欄塞一個寬 400 的絕對定位元素，整個看得到、蓋在第二欄上面', async ({ page }) => {
  await openWorkPage(page, 1180, 820)
  await stuff(page, 2, 'height:300px')
  await stuff(page, 1, 'height:40px')
  await stuff(page, 1, 'position:absolute;left:0;top:40px;width:400px;height:120px;z-index:1', 'test-popover')
  const popover = await box(page, '.test-popover')
  const second = await box(page, col(2))
  expect(popover.width).toBe(400)
  expect(popover.right).toBeGreaterThan(second.x + 100)
  expect(popover.y, '浮層和第二欄上下重疊').toBeGreaterThan(second.y)
  expect(popover.bottom, '浮層和第二欄上下重疊').toBeLessThan(second.bottom)
  for (const n of [1, 2, 3]) expect(await computed(page, col(n), ['overflow-x', 'overflow-y'])).toEqual({ 'overflow-x': 'visible', 'overflow-y': 'visible' })
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('test-popover') ?? false,
    [second.x + 50, popover.y + popover.height / 2])
  expect(hit, '第二欄範圍裡點得到浮層').toBe(true)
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
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: true }))
    await expect(page.locator('[data-banner]')).toHaveCount(1)
    const resolved = await resolveVars(page, [['background-color', 'var(--ppt-v4-ice)'], ['background-image', 'var(--ppt-v4-page-image)']])
    const shell = await computed(page, '.ppt-shell', BACKGROUND)
    expect(shell['background-color']).toBe(resolved['background-color|var(--ppt-v4-ice)'])
    expect(shell['background-image']).toBe(resolved['background-image|var(--ppt-v4-page-image)'])
    expect(shell['background-size']).toBe('360px 240px')
    expect(shell['background-repeat']).toBe('repeat')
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
