import { seedWaitingConnection } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'

// 小鎮地圖頁的頂列：第 4 版深色切面、白卡與兩顆鈕等高、班名日期同步指示同一行、鈴鐺位置、長班名、焦點框。
// 狀態一律經測試入口（window.__pptTest）帶入。
const READY = '.ppt-app[data-app-status="ready"]'
const TOPBAR = '.ppt-map-topbar'
const CARD = '.ppt-map-topbar__card'
const NAME = `${CARD} .ppt-class-name`
const DATE = '.ppt-map-topbar__date'
const SYNC = `${CARD} [data-sync-kind]`
const BELL_SLOT = '[data-ppt-bell-slot]'
const ENTER = `${TOPBAR} button:has-text("進入小鎮")`
const BACK = `${TOPBAR} button:has-text("返回列表")`

async function openMapPage(page, width) {
  await page.setViewportSize({ width, height: 900 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.mapPage))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await expect(page.locator(SYNC)).toHaveAccessibleName('已同步')
  return pageErrors
}

const box = (page, selector) => page.locator(selector).first().evaluate(element => {
  const rect = element.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
})
const centerY = rect => rect.y + rect.height / 2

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

function computed(page, selector, properties) {
  return page.locator(selector).first().evaluate((element, names) => {
    const style = getComputedStyle(element)
    return Object.fromEntries(names.map(name => [name, style.getPropertyValue(name)]))
  }, properties)
}

const CHECKS = {
  [TOPBAR]: {
    'background-color': 'var(--ppt-v4-band)', 'border-top-color': 'var(--ppt-v4-band)',
    'border-top-left-radius': 'var(--ppt-r-3)', 'box-shadow': 'var(--ppt-v4-band-shadow)',
  },
  [CARD]: {
    'background-color': 'var(--ppt-card)', 'border-top-color': 'var(--ppt-v4-on-band-line)',
    'border-top-left-radius': 'var(--ppt-r-2)', 'box-shadow': 'var(--ppt-v4-raised-shadow)',
  },
  [SYNC]: {
    display: 'flex', 'font-size': '13px',
  },
  [ENTER]: {
    'background-color': 'var(--ppt-ocean)', color: 'var(--ppt-on-ocean)', 'border-top-color': 'var(--ppt-v4-on-band-line)',
    'border-top-left-radius': 'var(--ppt-r-2)', 'box-shadow': 'var(--ppt-v4-raised-shadow)', 'font-weight': '700',
  },
  [BACK]: {
    'background-color': 'var(--ppt-card)', color: 'var(--ppt-btn2-fg)', 'border-top-color': 'var(--ppt-v4-on-band-line)',
    'border-top-left-radius': 'var(--ppt-r-2)', 'box-shadow': 'var(--ppt-v4-raised-shadow)',
  },
}

for (const width of [1180, 1440]) {
  test(`頂列外觀（寬度 ${width}）：切面、白卡、白卡裡的同步指示、兩顆鈕的底色、框線、圓角、陰影都是第 4 版變數的值`, async ({ page, baseURL }) => {
    const bandResponses = []
    page.on('response', response => {
      if (/\/band[^/]*\.svg(?:\?|$)/.test(response.url())) bandResponses.push({ url: response.url(), status: response.status() })
    })
    const pageErrors = await openMapPage(page, width)
    await seedWaitingConnection(page, 1)
    await expect(page.locator(SYNC)).toBeVisible()
    for (const [selector, expected] of Object.entries(CHECKS)) {
      const properties = Object.keys(expected)
      const actual = await computed(page, selector, properties)
      const resolved = await resolveVars(page, Object.entries(expected).filter(([, value]) => value.startsWith('var(')))
      for (const [property, value] of Object.entries(expected)) {
        const want = value.startsWith('var(') ? resolved[`${property}|${value}`] : value
        expect(actual[property], `${selector} 的 ${property}`).toBe(want)
      }
    }
    // 切面圖鋪滿頂列、不重複，經樣式變數載入同一來源的檔
    const band = await computed(page, TOPBAR, ['background-image', 'background-size', 'background-repeat'])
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

async function expectOneRowSameHeight(page, { height } = {}) {
  const card = await box(page, CARD)
  for (const selector of [ENTER, BACK]) {
    const button = await box(page, selector)
    expect(Math.abs(button.height - card.height), `${selector} 高`).toBeLessThanOrEqual(1)
    expect(Math.abs(button.y - card.y), `${selector} 上緣`).toBeLessThanOrEqual(1)
    expect(Math.abs(button.bottom - card.bottom), `${selector} 下緣`).toBeLessThanOrEqual(1)
    expect(button.x, `${selector} 在白卡右邊`).toBeGreaterThan(card.right)
  }
  if (height) expect(Math.abs(card.height - height), '共同高度').toBeLessThanOrEqual(1)
  const centers = await Promise.all([NAME, DATE, SYNC].map(async selector => centerY(await box(page, selector))))
  expect(Math.max(...centers) - Math.min(...centers), '班名、日期、同步指示的垂直中心').toBeLessThanOrEqual(2)
  return card
}

for (const width of [1440, 1180, 1024, 820]) {
  test(`等高與同一行（寬度 ${width}）：白卡與兩顆鈕同高同位，班名、日期、同步指示排在同一行`, async ({ page }) => {
    await openMapPage(page, width)
    await seedWaitingConnection(page, 1)
    await expect(page.locator(SYNC)).toBeVisible()
    await expectOneRowSameHeight(page, { height: 60 })
    if (width === 1180) expect((await box(page, TOPBAR)).height).toBe(92)
    // 日期不放進班名的元素裡，班名元素的字恰好是班名
    await expect(page.locator(NAME)).toHaveText('測試班')
    await expect(page.locator(DATE)).toHaveText(/^\d{4}\/\d{2}\/\d{2}$/)
  })
}

async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

async function expectClickablesAtLeast44(page, scope) {
  const small = await page.locator(scope).evaluate(root => [...root.querySelectorAll('button, a[href], input, label, [tabindex]:not([tabindex="-1"])')]
    .filter(element => element.getClientRects().length > 0)
    .map(element => ({ text: element.matches('.ppt-bell__trigger') ? element.getAttribute('aria-label') : element.textContent.trim(), rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width < 44 || rect.height < 44)
    .map(({ text, rect }) => `${text}：${rect.width}×${rect.height}`))
  expect(small).toEqual([])
}

test('寬度 390：白卡在第一列、兩顆鈕在第二列且彼此等高，班名與日期同一行，沒有水平捲動', async ({ page }) => {
  await openMapPage(page, 390)
  const card = await box(page, CARD)
  const enter = await box(page, ENTER)
  const back = await box(page, BACK)
  expect(enter.y).toBeGreaterThanOrEqual(card.bottom)
  expect(back.y).toBeGreaterThanOrEqual(card.bottom)
  expect(Math.abs(enter.height - back.height)).toBeLessThanOrEqual(1)
  expect(Math.abs(enter.y - back.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(centerY(await box(page, NAME)) - centerY(await box(page, DATE)))).toBeLessThanOrEqual(2)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  await expectClickablesAtLeast44(page, TOPBAR)

  // 很長的班名：用省略號，完整班名放提示文字；日期與同步指示的字不被裁掉，仍在白卡裡
  await seedWaitingConnection(page, 1)
  await expect(page.locator(SYNC)).toBeVisible()
  const longName = '測試用的很長很長的班級名稱'
  await page.evaluate(name => window.__pptTest.mapPage.renameClass(name), longName)
  await expect(page.locator(NAME)).toHaveText(longName)
  await expect(page.locator(NAME)).toHaveAttribute('title', longName)
  const name = await page.locator(NAME).evaluate(element => ({
    overflow: getComputedStyle(element).textOverflow, clipped: element.scrollWidth > element.clientWidth,
  }))
  expect(name).toEqual({ overflow: 'ellipsis', clipped: true })
  for (const selector of [DATE, SYNC]) {
    const clipped = await page.locator(selector).evaluate(element => element.scrollWidth > element.clientWidth)
    expect(clipped, selector).toBe(false)
  }
  const after = await box(page, CARD)
  for (const selector of [NAME, DATE, SYNC]) {
    const inner = await box(page, selector)
    expect(inner.x, selector).toBeGreaterThanOrEqual(after.x)
    expect(inner.right, selector).toBeLessThanOrEqual(after.right)
  }
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  await expectClickablesAtLeast44(page, TOPBAR)
})

const BELL_BUTTON = `${BELL_SLOT} > .ppt-bell__trigger`

async function showBell(page) {
  await page.evaluate(() => window.__pptTest.bell.seed({}))
  await expect(page.locator(BELL_BUTTON)).toBeVisible()
}

test('鈴鐺位置：白卡裡同步指示右邊有一個空的容器，寬 0、沒有字', async ({ page }) => {
  await openMapPage(page, 1180)
  await seedWaitingConnection(page, 1)
  await expect(page.locator(SYNC)).toBeVisible()
  const slot = page.locator(`${CARD} ${BELL_SLOT}`)
  await expect(slot).toHaveCount(1)
  const info = await slot.evaluate(element => ({
    width: element.getBoundingClientRect().width, text: element.textContent, afterSync: Boolean(element.previousElementSibling?.matches('[data-sync-kind]')),
  }))
  expect(info).toEqual({ width: 0, text: '', afterSync: true })
})

for (const width of [1180, 1024]) {
  test(`鈴鐺位置（寬度 ${width}）：顯示實際 44×44 鈴鐺，白卡仍是一行、不碰到右邊兩顆鈕、頂列高度不變；關閉清單後位置不變`, async ({ page }) => {
    await openMapPage(page, width)
    await seedWaitingConnection(page, 1)
    await expect(page.locator(SYNC)).toBeVisible()
    const before = await box(page, TOPBAR)
    await showBell(page)
    const bell = await box(page, BELL_BUTTON)
    const sync = await box(page, SYNC)
    expect([bell.width, bell.height]).toEqual([44, 44])
    expect(bell.x).toBeGreaterThanOrEqual(sync.right)
    expect(Math.abs(centerY(bell) - centerY(sync))).toBeLessThanOrEqual(2)
    const card = await expectOneRowSameHeight(page, { height: 60 })
    expect(bell.right).toBeLessThanOrEqual(card.right)
    expect((await box(page, TOPBAR)).height).toBe(before.height)

    await page.locator(BELL_BUTTON).click()
    await expect(page.getByRole('region', { name: '通知' })).toBeVisible()
    await page.locator(BELL_BUTTON).click()
    await expect(page.getByRole('region', { name: '通知' })).toBeHidden()
    expect(await box(page, BELL_BUTTON)).toEqual(bell)
  })
}

test('鈴鐺位置（寬度 390）：顯示實際 44×44 鈴鐺不造成水平捲動', async ({ page }) => {
  await openMapPage(page, 390)
  await showBell(page)
  await expect(page.locator(BELL_BUTTON)).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
})

const EIGHT_CHARS = '測試用的八字班名'

for (const width of [1180, 1024]) {
  test(`長班名（寬度 ${width}）：班名改成八個字，白卡仍是一行，班名可用省略號，日期與同步指示不被擠出白卡`, async ({ page }) => {
    await openMapPage(page, width)
    await seedWaitingConnection(page, 1)
    await expect(page.locator(SYNC)).toBeVisible()
    await page.evaluate(name => window.__pptTest.mapPage.renameClass(name), EIGHT_CHARS)
    await expect(page.locator(NAME)).toHaveText(EIGHT_CHARS)
    await expect(page.locator(NAME)).toHaveAttribute('title', EIGHT_CHARS)
    const card = await expectOneRowSameHeight(page, { height: 60 })
    const style = await computed(page, NAME, ['text-overflow', 'white-space', 'overflow-x'])
    expect(style).toEqual({ 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'overflow-x': 'hidden' })
    for (const selector of [DATE, SYNC]) {
      const inner = await box(page, selector)
      expect(inner.x, selector).toBeGreaterThanOrEqual(card.x)
      expect(inner.right, selector).toBeLessThanOrEqual(card.right)
      expect(await page.locator(selector).evaluate(element => element.scrollWidth > element.clientWidth), selector).toBe(false)
    }
  })
}

test('長班名：超過八個字時用省略號截斷，完整班名在提示文字裡', async ({ page }) => {
  await openMapPage(page, 1180)
  const longName = '測試用的九個字的班名'
  await page.evaluate(name => window.__pptTest.mapPage.renameClass(name), longName)
  await expect(page.locator(NAME)).toHaveText(longName)
  await expect(page.locator(NAME)).toHaveAttribute('title', longName)
  expect(await page.locator(NAME).evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  // 八個字（對照組）不截斷
  await page.evaluate(name => window.__pptTest.mapPage.renameClass(name), EIGHT_CHARS)
  await expect(page.locator(NAME)).toHaveText(EIGHT_CHARS)
  expect(await page.locator(NAME).evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false)
})

async function focusRing(page) {
  return page.evaluate(() => {
    const element = document.activeElement
    const style = getComputedStyle(element)
    return {
      text: element.matches('.ppt-bell__trigger') ? element.getAttribute('aria-label') : element.textContent.trim(), inTopbar: Boolean(element.closest('.ppt-map-topbar')),
      outlineColor: style.outlineColor, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, boxShadow: style.boxShadow,
    }
  })
}

test('焦點：頂列上每個可點元件用 Tab 拿到焦點時，外圈是深色切面專用的焦點框', async ({ page }) => {
  await openMapPage(page, 1180)
  await showBell(page)
  const resolved = await resolveVars(page, [
    ['outline-color', 'var(--ppt-focus-band-outer)'], ['color', 'var(--ppt-focus-band-inner)'], ['outline-color', 'var(--ppt-focus-outer)'],
  ])
  const bandOuter = resolved['outline-color|var(--ppt-focus-band-outer)']
  const bandInner = resolved['color|var(--ppt-focus-band-inner)']
  expect(bandOuter).not.toBe(resolved['outline-color|var(--ppt-focus-outer)'])
  const seen = []
  await page.locator('body').focus()
  for (let press = 0; press < 4; press++) {
    await page.keyboard.press('Tab')
    const ring = await focusRing(page)
    expect(ring.inTopbar, `第 ${press + 1} 次 Tab 落在 ${ring.text}`).toBe(true)
    expect(ring.outlineStyle, ring.text).toBe('solid')
    expect(ring.outlineWidth, ring.text).toBe('3px')
    expect(ring.outlineColor, ring.text).toBe(bandOuter)
    expect(ring.boxShadow, ring.text).toContain(bandInner)
    seen.push(ring.text)
  }
  expect(seen).toEqual(['✓ 已同步', '通知，目前沒有要處理的事', '進入小鎮', '返回列表'])
})
