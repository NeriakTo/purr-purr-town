import { seedWaitingConnection } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'
import { saveTestPin } from './pin-fixture.js'

// 工作畫面的頁首：第 4 版深色切面、白卡與十一顆鈕等高、和地圖頁頂列同高同位、長班名、鈴鐺位置、焦點框。
// 狀態一律經測試入口（window.__pptTest）帶入。
const READY = '.ppt-app[data-app-status="ready"]'
const HEADER = '.ppt-work-topbar'
const CARD = '.ppt-work-topbar__card'
const MAP_BUTTON = '.ppt-work-topbar__map'
const NAME = `${CARD} .ppt-class-name`
const NAME_COL = '.ppt-work-topbar__name-col'
const BAR = '.ppt-work-topbar__bar'
const RATE = '.ppt-work-topbar__rate'
const SYNC = `${CARD} [data-sync-kind]`
const BELL_SLOT = '[data-ppt-bell-slot]'
const BUTTONS = '.ppt-work-topbar__nav > button'
const FUNCTION_CODES = ['tasks', 'history', 'shop', 'wealth', 'tools', 'seating', 'squads', 'comments', 'settings']
const BUTTON_NAMES = ['任務總覽', '村莊歷史', '橘喵商店', '財富榜', '課堂法寶', '座位表', '小隊管理', '評語助手', '村莊設定', '鎖上', '學生點收', '返回列表']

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
    await expectStyles(page, HEADER, frame('var(--ppt-v4-band)', 'var(--ppt-v4-band)', '1px', 'var(--ppt-r-3)', 'var(--ppt-v4-band-shadow)'), { count: 1 })
    await expectStyles(page, CARD, frame('var(--ppt-card)', 'var(--ppt-v4-on-band-line)', '1px', 'var(--ppt-r-2)', 'var(--ppt-v4-raised-shadow)'), { count: 1 })
    await expectStyles(page, MAP_BUTTON, frame('var(--ppt-card)', 'var(--ppt-box-line)', '1px', 'var(--ppt-r-3)', 'var(--ppt-v4-sh-btn)'), { count: 1 })
    await seedWaitingConnection(page, 1)
    await expect(page.locator(SYNC)).toHaveAccessibleName('離線')
    await expect(page.locator('[data-banner=offline]')).toContainText('待送 1 筆')
    await expectStyles(page, SYNC, { display: 'flex', 'font-size': '13px' }, { count: 1 })
    await expectStyles(page, BAR, {
      'background-color': 'var(--ppt-track)', 'border-top-color': 'var(--ppt-btn-line)', 'border-top-width': '1px',
      'border-top-left-radius': 'var(--ppt-r-1)', height: '10px',
    }, { count: 1 })
    for (const [index, code] of FUNCTION_CODES.entries()) {
      const selector = `${BUTTONS} >> nth=${index}`
      await expectStyles(page, selector, frame('var(--ppt-card)', 'var(--ppt-v4-on-band-line)', '1px', 'var(--ppt-r-2)',
        `inset 0 -4px 0 var(--ppt-roof-${code}), var(--ppt-v4-raised-shadow)`), { count: 1 })
      const roof = await resolveVars(page, [['color', `var(--ppt-roof-${code})`]])
      const shadow = (await computedAll(page, selector, ['box-shadow']))[0]['box-shadow']
      expect(shadow, `${BUTTON_NAMES[index]} 的屋頂色窄條`).toContain(`${roof[`color|var(--ppt-roof-${code})`]} 0px -4px 0px 0px inset`)
    }
    await expectStyles(page, `${BUTTONS} >> nth=9`, frame('var(--ppt-card)', 'var(--ppt-ocean)', '2px', 'var(--ppt-r-2)', 'var(--ppt-v4-raised-shadow)'), { count: 1 })
    await expectStyles(page, `${BUTTONS} >> nth=10`, frame('var(--ppt-card)', 'var(--ppt-v4-on-band-line)', '1px', 'var(--ppt-r-2)', 'var(--ppt-v4-raised-shadow)'), { count: 1 })
    await expectStyles(page, `${BUTTONS} >> nth=11`, frame('var(--ppt-card)', 'var(--ppt-v4-on-band-line)', '1px', 'var(--ppt-r-2)', 'var(--ppt-v4-raised-shadow)'), { count: 1 })
    for (const index of [9, 10, 11]) {
      const shadow = (await computedAll(page, `${BUTTONS} >> nth=${index}`, ['box-shadow']))[0]['box-shadow']
      expect(shadow, `${BUTTON_NAMES[index]} 沒有窄條`).not.toContain('inset')
    }
    // 切面圖鋪滿頁首、不重複，經樣式變數載入同一來源的檔
    const band = (await computedAll(page, HEADER, ['background-image', 'background-size', 'background-repeat']))[0]
    const bandImage = await resolveVars(page, [['background-image', 'var(--ppt-v4-band-image)']])
    expect(band['background-image']).toBe(bandImage['background-image|var(--ppt-v4-band-image)'])
    expect(band['background-image']).toMatch(/^url\(/)
    expect(band['background-size']).toBe('100% 100%')
    expect(band['background-repeat']).toBe('no-repeat')
    await expect.poll(() => bandResponses.length).toBeGreaterThan(0)
    for (const response of bandResponses) {
      expect(new URL(response.url).origin).toBe(new URL(baseURL).origin)
      expect(response.status).toBe(200)
    }
    expect(pageErrors).toEqual([])
  })
}

// 一行：十一顆鈕和白卡等高、上下緣切齊，都在白卡右邊。回傳白卡與鈕的位置。
async function expectOneRow(page) {
  const card = await box(page, CARD)
  const buttons = await boxes(page, BUTTONS)
  expect(buttons).toHaveLength(12)
  expect(Math.abs(card.height - 60), '白卡高').toBeLessThanOrEqual(1)
  for (const [index, button] of buttons.entries()) {
    expect(Math.abs(button.height - 60), `${BUTTON_NAMES[index]} 高`).toBeLessThanOrEqual(1)
    expect(Math.abs(button.y - card.y), `${BUTTON_NAMES[index]} 上緣`).toBeLessThanOrEqual(1)
    expect(Math.abs(button.bottom - card.bottom), `${BUTTON_NAMES[index]} 下緣`).toBeLessThanOrEqual(1)
    expect(button.x, `${BUTTON_NAMES[index]} 在白卡右邊`).toBeGreaterThan(card.right)
  }
  expect(Math.abs((await box(page, HEADER)).height - 92), '頁首外框高').toBeLessThanOrEqual(1)
  return { card, buttons }
}

for (const [width, buttonWidth] of [[1440, 58], [1180, 54]]) {
  test(`等高與位置（寬度 ${width}）：白卡與十一顆鈕都 60 高、切齊，鈕寬 ${buttonWidth}、鈕距 8，白卡右緣到第一顆鈕 52，進度條在班名正下方`, async ({ page }) => {
    await openWorkPage(page, width)
    await seedWaitingConnection(page, 1)
    const { card, buttons } = await expectOneRow(page)
    for (const [index, button] of buttons.entries()) expect(button.width, `${BUTTON_NAMES[index]} 寬`).toBeCloseTo(buttonWidth, 0)
    for (let index = 1; index < buttons.length; index++) {
      expect(buttons[index].x - buttons[index - 1].right, `第 ${index} 段鈕距`).toBeCloseTo(8, 0)
    }
    expect(Math.abs(buttons[0].x - card.right - 52), '白卡右緣到第一顆鈕').toBeLessThanOrEqual(1)

    const mapButton = await box(page, MAP_BUTTON)
    expect([mapButton.width, mapButton.height]).toEqual([44, 50])
    const inner = { top: card.y + 1, bottom: card.bottom - 1 }
    expect(Math.abs((mapButton.y - inner.top) - (inner.bottom - mapButton.bottom)), '地圖鈕上下留白').toBeLessThanOrEqual(1)

    const name = await box(page, NAME)
    const column = await box(page, NAME_COL)
    const bar = await box(page, BAR)
    expect(bar.height).toBe(10)
    expect(bar.y, '進度條在班名下面').toBeGreaterThanOrEqual(name.bottom)
    expect(Math.abs(bar.x - name.x), '進度條和班名左緣切齊').toBeLessThanOrEqual(1)
    expect(Math.abs(bar.width - column.width), '進度條寬等於班名欄寬').toBeLessThanOrEqual(1)
    for (const inside of [bar, name, await box(page, RATE), await box(page, SYNC), mapButton]) {
      expect(inside.x).toBeGreaterThanOrEqual(card.x)
      expect(inside.right).toBeLessThanOrEqual(card.right)
      expect(inside.y).toBeGreaterThanOrEqual(card.y)
      expect(inside.bottom).toBeLessThanOrEqual(card.bottom)
    }
    expect((await box(page, RATE)).x, '達成率在班名欄右邊').toBeGreaterThanOrEqual(column.right)
  })
}

for (const width of [1440, 1180]) {
  test(`兩頁頁首同高同位（寬度 ${width}）：地圖頁頂列與工作畫面頁首的外框位置與大小相差不超過 1`, async ({ page }) => {
    await openWorkPage(page, width)
    const work = await box(page, HEADER)
    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    await expect(page.locator('[data-page="map"]')).toHaveCount(1)
    const map = await box(page, '.ppt-map-topbar')
    for (const key of ['x', 'y', 'width', 'height']) expect(Math.abs(work[key] - map[key]), key).toBeLessThanOrEqual(1)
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
      const { card } = await expectOneRow(page)
      const style = (await computedAll(page, NAME, ['text-overflow', 'white-space', 'overflow-x']))[0]
      expect(style).toEqual({ 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'overflow-x': 'hidden' })
      expect((await box(page, NAME_COL)).width, '班名欄不小於 88').toBeGreaterThanOrEqual(88)
      for (const selector of [RATE, SYNC, NAME_COL, BAR]) {
        const inner = await box(page, selector)
        expect(inner.x, selector).toBeGreaterThanOrEqual(card.x)
        expect(inner.right, selector).toBeLessThanOrEqual(card.right)
      }
      for (const selector of [RATE, SYNC]) {
        expect(await page.locator(selector).evaluate(element => element.scrollWidth > element.clientWidth), selector).toBe(false)
      }
      expect(await page.locator(`${CARD} ${BELL_SLOT}`).count(), '鈴鐺位置在白卡裡').toBe(1)
    }
  })
}

const BELL_BUTTON = `${BELL_SLOT} > .ppt-bell__trigger`

async function showBell(page) {
  await page.evaluate(() => window.__pptTest.bell.seed({}))
  await expect(page.locator(BELL_BUTTON)).toBeVisible()
}

test('鈴鐺位置：白卡裡同步指示右邊有一個空的容器，寬 0、沒有字', async ({ page }) => {
  await openWorkPage(page, 1180)
  await seedWaitingConnection(page, 1)
  await expect(page.locator(SYNC)).toBeVisible()
  const slot = page.locator(`${CARD} ${BELL_SLOT}`)
  await expect(slot).toHaveCount(1)
  const info = await slot.evaluate(element => ({
    width: element.getBoundingClientRect().width, text: element.textContent, afterSync: Boolean(element.previousElementSibling?.querySelector('[data-sync-kind]')),
  }))
  expect(info).toEqual({ width: 0, text: '', afterSync: true })
})

for (const width of [1440, 1180, 1163]) {
  test(`鈴鐺位置（寬度 ${width}）：顯示實際 44×44 鈴鐺，頁首仍是一行、白卡 60、頁首 92；關閉清單後位置不變`, async ({ page }) => {
    await openWorkPage(page, width)
    await seedWaitingConnection(page, 1)
    await showBell(page)
    const bell = await box(page, BELL_BUTTON)
    const sync = await box(page, SYNC)
    expect([bell.width, bell.height]).toEqual([44, 44])
    expect(bell.x).toBeGreaterThanOrEqual(sync.right)
    const { card } = await expectOneRow(page)
    expect(bell.right).toBeLessThanOrEqual(card.right)
    expect((await box(page, NAME_COL)).width, '班名欄不小於 88').toBeGreaterThanOrEqual(88)

    await page.locator(BELL_BUTTON).click()
    await expect(page.getByRole('region', { name: '通知' })).toBeVisible()
    await page.locator(BELL_BUTTON).click()
    await expect(page.getByRole('region', { name: '通知' })).toBeHidden()
    expect(await box(page, BELL_BUTTON)).toEqual(bell)
  })
}

async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

test('鈴鐺位置（寬度 390）：顯示實際 44×44 鈴鐺不造成水平捲動', async ({ page }) => {
  await openWorkPage(page, 390)
  await showBell(page)
  await expect(page.locator(BELL_BUTTON)).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
})

async function focusRing(page) {
  return page.evaluate(() => {
    const element = document.activeElement
    const style = getComputedStyle(element)
    return {
      text: element.matches('.ppt-bell__trigger') ? element.getAttribute('aria-label') : element.textContent.trim(), inHeader: Boolean(element.closest('.ppt-work-topbar')),
      outlineColor: style.outlineColor, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, boxShadow: style.boxShadow,
    }
  })
}

test('焦點：頁首每個可點元件用 Tab 拿到焦點時是切面專用的焦點框，九顆鈕仍帶屋頂色窄條與硬底陰影，地圖鈕仍帶自己的硬底陰影', async ({ page }) => {
  await openWorkPage(page, 1180)
  await showBell(page)
  const resolved = await resolveVars(page, [
    ['outline-color', 'var(--ppt-focus-band-outer)'], ['color', 'var(--ppt-focus-band-inner)'], ['outline-color', 'var(--ppt-focus-outer)'],
    ['box-shadow', 'var(--ppt-v4-raised-shadow)'], ['box-shadow', 'var(--ppt-v4-sh-btn)'],
    ...FUNCTION_CODES.map(code => ['color', `var(--ppt-roof-${code})`]),
  ])
  const bandOuter = resolved['outline-color|var(--ppt-focus-band-outer)']
  const bandInner = resolved['color|var(--ppt-focus-band-inner)']
  const raised = resolved['box-shadow|var(--ppt-v4-raised-shadow)']
  const shButton = resolved['box-shadow|var(--ppt-v4-sh-btn)']
  expect(bandOuter).not.toBe(resolved['outline-color|var(--ppt-focus-outer)'])
  const expected = ['地圖', '✓ 已同步', '通知，目前沒有要處理的事', ...BUTTON_NAMES]
  const seen = []
  // 設定 PIN 的視窗曾把焦點帶到頁首中段。讓本案能從頁首第一顆鈕重新巡覽。
  await page.locator('body').evaluate(body => body.setAttribute('tabindex', '-1'))
  await page.locator('body').focus()
  for (let press = 0; press < expected.length; press++) {
    await page.keyboard.press('Tab')
    const ring = await focusRing(page)
    expect(ring.inHeader, `第 ${press + 1} 次 Tab 落在 ${ring.text}`).toBe(true)
    expect(ring.outlineStyle, ring.text).toBe('solid')
    expect(ring.outlineWidth, ring.text).toBe('3px')
    expect(ring.outlineColor, ring.text).toBe(bandOuter)
    expect(ring.boxShadow.startsWith(`${bandInner} 0px 0px 0px 2px`), `${ring.text}：${ring.boxShadow}`).toBe(true)
    const index = press - 3
    if (index >= 0 && index < 9) {
      const roof = resolved[`color|var(--ppt-roof-${FUNCTION_CODES[index]})`]
      expect(ring.boxShadow, `${ring.text} 的窄條`).toContain(`${roof} 0px -4px 0px 0px inset`)
      expect(ring.boxShadow.endsWith(raised), `${ring.text} 的硬底陰影`).toBe(true)
    }
    if (press === 0) expect(ring.boxShadow.endsWith(shButton), '地圖鈕的硬底陰影').toBe(true)
    if (press >= 12) expect(ring.boxShadow.endsWith(raised), `${ring.text} 的硬底陰影`).toBe(true)
    seen.push(ring.text)
  }
  expect(seen).toEqual(expected)
})
