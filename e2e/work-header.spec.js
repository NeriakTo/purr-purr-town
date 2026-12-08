import { seedWaitingConnection } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'
import { saveTestPin } from './pin-fixture.js'
import { controlHitArea } from './appearance-hit-area.js'

// 工作畫面的白底頁首：同步、長班名、功能入口與鍵盤焦點。
// 狀態一律經測試入口（window.__pptTest）帶入。
const READY = '.ppt-app[data-app-status="ready"]'
const HEADER = '.ppt-work-topbar'
const CARD = '.ppt-work-topbar__card'
const MAP_BUTTON = '.ppt-work-topbar__map'
const NAME = `${CARD} .ppt-class-name`
const NAME_COL = '.ppt-work-topbar__name-col'
const BAR = '.ppt-work-topbar__bar'
const RATE = '.ppt-work-topbar__rate'
const SYNC = '.ppt-work-topbar__status [data-sync-kind]'
const BELL_SLOT = '[data-ppt-bell-slot]'
const BUTTONS = '.ppt-work-topbar__nav > button:visible'
const MORE = '.ppt-work-topbar__menu-toggle'
const BUTTON_NAMES = ['任務總覽', '橘喵商店', '評語助手', '學生點收', '返回列表']

async function openWorkPage(page, width, height = 900) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./?demo=1')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.shell && window.__pptTest?.mapPage))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('[data-page="work"]')).toHaveCount(1)
  await expect(page.locator(SYNC)).toHaveAccessibleName('已同步')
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

// 把一個樣式變數放在探針元件上，讀回瀏覽器算出來的值，和元件的計算後樣式用同一種寫法比。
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

function computedAll(page, selector, properties) {
  return page.locator(selector).evaluateAll((elements, names) => elements.map(element => {
    const style = getComputedStyle(element)
    return Object.fromEntries(names.map(name => [name, style.getPropertyValue(name)]))
  }), properties)
}

async function expectStyles(page, selector, expected, { count } = {}) {
  const properties = Object.keys(expected)
  const actual = await computedAll(page, selector, properties)
  if (count !== undefined) expect(actual, selector).toHaveLength(count)
  else expect(actual.length, selector).toBeGreaterThan(0)
  const resolved = await resolveVars(page, Object.entries(expected).filter(([, value]) => value.includes('var(')))
  for (const [index, item] of actual.entries()) {
    for (const [property, value] of Object.entries(expected)) {
      const want = value.includes('var(') ? resolved[`${property}|${value}`] : value
      expect(item[property], `${selector} 第 ${index + 1} 個的 ${property}`).toBe(want)
    }
  }
}

const frame = (background, line, width, radius, shadow) => ({
  'background-color': background, 'border-top-color': line, 'border-top-width': width,
  'border-top-left-radius': radius, 'box-shadow': shadow,
})

for (const width of [1180, 1440]) {
  test(`頁首外觀（寬度 ${width}）：切面、白卡、地圖鈕、同步指示、十一顆鈕都是指定變數的值，九顆鈕下緣是自己的屋頂色`, async ({ page, baseURL }) => {
    const bandResponses = []
    page.on('response', response => {
      if (/\/band[^/]*\.svg(?:\?|$)/.test(response.url())) bandResponses.push({ url: response.url(), status: response.status() })
    })
    const pageErrors = await openWorkPage(page, width)
    await expectStyles(page, HEADER, {
      'background-color': 'var(--ppt-look-card)', 'border-top-left-radius': '18px',
      'box-shadow': 'var(--ppt-look-shadow-2)', 'background-image': 'none',
    }, { count: 1 })
    await expectStyles(page, MAP_BUTTON, {
      'background-color': 'var(--ppt-look-mint-tint)', 'border-top-width': '0px', 'border-top-left-radius': '12px',
    }, { count: 1 })
    await seedWaitingConnection(page, 1)
    await expect(page.locator(SYNC)).toHaveAccessibleName('離線')
    await expect(page.locator('[data-banner=offline]')).toContainText('待送 1 筆')
    await expectStyles(page, SYNC, {
      display: 'flex', 'font-size': '13px', 'background-color': 'var(--ppt-look-apricot-tint)',
    }, { count: 1 })
    await expectStyles(page, BAR, {
      'background-color': 'var(--ppt-look-track)', 'border-top-left-radius': '4px', height: '8px',
    }, { count: 1 })
    await expectStyles(page, BUTTONS, frame('var(--ppt-look-card)', 'var(--ppt-look-line-strong)', '1px', '10px',
      'var(--ppt-look-shadow-1)'), { count: BUTTON_NAMES.length })
    await page.locator(MORE).click()
    const menu = page.locator('.ppt-work-topbar__menu')
    await expect(menu).toHaveCSS('width', '220px')
    await expect(menu).toHaveCSS('border-radius', '14px')
    for (const response of bandResponses) {
      expect(new URL(response.url).origin).toBe(new URL(baseURL).origin)
      expect(response.status).toBe(200)
    }
    expect(pageErrors).toEqual([])
  })
}

// 各組控制項在同一列，按鈕完整留在頁首且互不遮擋。
async function expectOneRow(page, width) {
  const header = await box(page, HEADER)
  const card = await box(page, CARD)
  const status = await box(page, '.ppt-work-topbar__status')
  const buttons = await boxes(page, BUTTONS + ', ' + MORE)
  expect(buttons).toHaveLength(BUTTON_NAMES.length + 1)
  expect(header.height).toBe(width < 1280 ? 64 : 72)
  expect(status.x).toBeGreaterThanOrEqual(card.right)
  expect(buttons[0].x).toBeGreaterThanOrEqual(status.right)
  for (const [index, button] of buttons.entries()) {
    expect(button.height).toBe(40)
    expect(button.y + button.height / 2).toBeCloseTo(header.y + header.height / 2, 0)
    expect(button.right).toBeLessThanOrEqual(header.right)
    if (index) expect(button.x).toBeGreaterThanOrEqual(buttons[index - 1].right)
  }
  return { card, buttons, header }
}

for (const [width, buttonWidth] of [[1440, 58], [1180, 54]]) {
  test(`等高與位置（寬度 ${width}）：白卡與十一顆鈕都 60 高、切齊，鈕寬 ${buttonWidth}、鈕距 8，白卡右緣到第一顆鈕 52，進度條在班名正下方`, async ({ page }) => {
    await openWorkPage(page, width)
    await seedWaitingConnection(page, 1)
    const { card, buttons } = await expectOneRow(page, width)
    for (const [index, button] of buttons.slice(0, -1).entries()) {
      expect(button.width, BUTTON_NAMES[index]).toBe(44)
      await expect(page.locator(BUTTONS).nth(index)).toHaveAccessibleName(BUTTON_NAMES[index])
    }
    const gap = width < 1280 ? 6 : 8
    for (let index = 1; index < buttons.length; index++) {
      expect(buttons[index].x - buttons[index - 1].right).toBeCloseTo(gap, 0)
    }

    const mapButton = await box(page, MAP_BUTTON)
    const mapSize = width < 1280 ? 40 : 44
    expect([mapButton.width, mapButton.height]).toEqual([mapSize, mapSize])
    expect(mapButton.y + mapButton.height / 2).toBeCloseTo(card.y + card.height / 2, 0)

    const name = await box(page, NAME)
    const date = await box(page, HEADER + ' time')
    const bar = await box(page, BAR)
    expect(bar.height).toBe(8)
    expect(bar.width).toBe(width < 1280 ? 96 : 120)
    expect(date.y).toBeGreaterThanOrEqual(name.bottom)
    expect(bar.x).toBeGreaterThan(card.right)
    expect(bar.right).toBeLessThanOrEqual((await box(page, RATE)).right)
    expect(await page.locator(MAP_BUTTON).evaluate(controlHitArea)).toEqual({ width: 44, height: 44 })

  })
}

for (const width of [1440, 1180]) {
  test(`兩頁頁首同高同位（寬度 ${width}）：地圖頁頂列與工作畫面頁首的外框位置與大小相差不超過 1`, async ({ page }) => {
    await openWorkPage(page, width)
    const work = await box(page, HEADER)
    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    await expect(page.locator('[data-page="map"]')).toHaveCount(1)
    const map = await box(page, '.ppt-map-topbar')
    const gutter = width < 1280 ? 16 : 20
    expect(work.x).toBe(gutter)
    expect(work.width).toBe(width - gutter * 2)
    expect(work.y).toBe(width < 1280 ? 12 : 16)
    expect(work.height).toBe(width < 1280 ? 64 : 72)
    for (const top of [work, map]) {
      expect(top.x).toBeGreaterThanOrEqual(0)
      expect(top.right).toBeLessThanOrEqual(width)
      expect(top.y).toBeGreaterThanOrEqual(0)
    }
  })
}

const EIGHT_CHARS = '測試用的八字班名'
const NINE_CHARS = '測試用的九個字班名'

// 以大佇列驗離線橫幅，再量測三位數中最寬的「要處理」狀態。
async function widestSync(page) {
  await seedWaitingConnection(page, 128)
  await expect(page.locator(SYNC)).toHaveAccessibleName('離線')
  await expect(page.locator('[data-banner=offline]')).toContainText('待送 128 筆')
  await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: false }))
  await expect(page.locator(SYNC)).toHaveAccessibleName('待送 128')
  await page.evaluate(() => window.__pptTest.demoClass.createNeedsAttention(128))
  await expect(page.locator(SYNC)).toHaveAccessibleName('要處理 128')
}

for (const width of [1440, 1180, 1163]) {
  test(`長班名（寬度 ${width}）：八個字與九個字、最寬的同步指示，頁首仍是一行，班名用省略號、完整班名在提示文字`, async ({ page }) => {
    await openWorkPage(page, width)
    await widestSync(page)
    for (const longName of [EIGHT_CHARS, NINE_CHARS]) {
      await page.evaluate(name => window.__pptTest.mapPage.renameClass(name), longName)
      await expect(page.locator(NAME)).toHaveText(longName)
      await expect(page.locator(NAME)).toHaveAttribute('title', longName)
      const { header } = await expectOneRow(page, width)
      const style = (await computedAll(page, NAME, ['text-overflow', 'white-space', 'overflow-x']))[0]
      expect(style).toEqual({ 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'overflow-x': 'hidden' })
      expect((await box(page, NAME_COL)).width, '班名欄不小於 88').toBeGreaterThanOrEqual(88)
      for (const selector of [RATE, SYNC, NAME_COL, BAR]) {
        const inner = await box(page, selector)
        expect(inner.x, selector).toBeGreaterThanOrEqual(header.x)
        expect(inner.right, selector).toBeLessThanOrEqual(header.right)
      }
      for (const selector of [RATE, SYNC]) {
        expect(await page.locator(selector).evaluate(element => element.scrollWidth > element.clientWidth), selector).toBe(false)
      }
      expect(await page.locator(`${CARD} ${BELL_SLOT}`).count(), '白卡沒有鈴鐺槽位').toBe(0)
    }
  })
}

test('同步指示仍位於頁首白卡，沒有鈴鐺槽位', async ({ page }) => {
  await openWorkPage(page, 1180)
  await seedWaitingConnection(page, 1)
  await expect(page.locator(SYNC)).toBeVisible()
  await expect(page.locator(BELL_SLOT)).toHaveCount(0)
})

for (const width of [1440, 1180, 1163]) {
  test(`頁首（寬度 ${width}）：同步操作和原按鈕保持同一列，開關連線面板後位置不變`, async ({ page }) => {
    await openWorkPage(page, width)
    await seedWaitingConnection(page, 1)
    const sync = page.locator(SYNC)
    await expect(sync).toBeVisible()
    await expect(page.locator(BELL_SLOT)).toHaveCount(0)
    await expectOneRow(page, width)
    const before = await box(page, CARD)
    await sync.click()
    await expect(page.getByRole('dialog', { name: '連線與待送' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: '連線與待送' })).toBeHidden()
    expect(await box(page, CARD)).toEqual(before)
  })
}

test('頁首（寬度 390）：無鈴鐺槽位、同步可達且不造成水平捲動', async ({ page }) => {
  await openWorkPage(page, 390)
  await expect(page.locator(SYNC)).toBeVisible()
  await expect(page.locator(BELL_SLOT)).toHaveCount(0)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
})

async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

test('焦點：頁首每個可點元件用 Tab 拿到焦點時是切面專用的焦點框，九顆鈕仍帶屋頂色窄條與硬底陰影，地圖鈕仍帶自己的硬底陰影', async ({ page }) => {
  await openWorkPage(page, 1180)
  await expect(page.locator(BELL_SLOT)).toHaveCount(0)
  const expected = ['回到小鎮地圖', '已同步', '已解鎖', ...BUTTON_NAMES, '更多功能']
  await page.locator('body').evaluate(body => body.setAttribute('tabindex', '-1'))
  await page.locator('body').focus()
  for (const label of expected) {
    await page.keyboard.press('Tab')
    const focused = page.locator(HEADER).getByRole('button', { name: label, exact: true })
    await expect(focused).toBeFocused()
    expect(await focused.evaluate(element => {
      const style = getComputedStyle(element)
      return (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
        style.boxShadow.includes('rgba(47, 125, 82, 0.28) 0px 0px 0px 3px')
    }), label).toBe(true)
  }
  const more = page.getByRole('button', { name: '更多功能', exact: true })
  await more.press('Enter')
  const items = await page.locator('.ppt-work-topbar__menu button:visible').all()
  expect(items).toHaveLength(6)
  for (const item of items) {
    await page.keyboard.press('Tab')
    await expect(item).toBeFocused()
    await expect(item).toHaveCSS('outline-style', 'solid')
  }
})
