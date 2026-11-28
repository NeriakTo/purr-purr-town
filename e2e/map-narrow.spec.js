import { expect, test } from '@playwright/test'

// 小鎮地圖頁的單欄版：容器 1024 以下沒有可點的地圖，由上到下是頂列、裝飾帶位置、九列清單、進班開關。
const READY = '.ppt-app[data-app-status="ready"]'
const AREA = '.ppt-map-area'
const DECO = '.ppt-map-deco'
const LIST = '.ppt-map-list'
const ENTRY = '.ppt-map-entry'
const FUNCTION_NAMES = ['任務總覽', '村莊歷史', '橘喵商店', '財富榜', '課堂法寶', '座位表', '小隊管理', '評語助手', '村莊設定']

async function openMapPage(page, width) {
  await page.setViewportSize({ width, height: 900 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await expect(page.locator('[data-page="map"]')).toHaveCount(1)
  return pageErrors
}

// 從頁面最上方一路按 Tab，記下每一個拿到焦點的元件（回到 body 或走完一輪就停）。
async function tabStops(page) {
  await page.locator('body').focus()
  const stops = []
  for (let press = 0; press < 40; press++) {
    await page.keyboard.press('Tab')
    const stop = await page.evaluate(() => {
      const element = document.activeElement
      if (!element || element === document.body) return null
      return { className: String(element.className), text: element.textContent.trim() }
    })
    if (!stop || stops.some(item => item.className === stop.className && item.text === stop.text)) break
    stops.push(stop)
  }
  return stops
}

for (const width of [390, 820, 1000]) {
  test(`單欄版（寬度 ${width}）：沒有地圖區與地圖按鈕；由上到下是頂列、裝飾帶位置、九列清單、進班開關`, async ({ page }) => {
    const pageErrors = await openMapPage(page, width)
    await expect(page.locator(AREA)).toBeHidden()
    await expect(page.locator('.ppt-map-building:visible, .ppt-map-plaza:visible')).toHaveCount(0)

    const deco = page.locator(DECO)
    await expect(deco).toBeVisible()
    const image = deco.locator('img')
    await expect(image).toHaveCount(1)
    expect(await image.evaluate(async node => { await node.decode(); return node.naturalWidth })).toBeGreaterThan(0)
    const info = await deco.evaluate(element => ({
      height: element.getBoundingClientRect().height, text: element.textContent, tabIndex: element.tabIndex,
      hidden: element.getAttribute('aria-hidden'), children: element.children.length,
      background: getComputedStyle(element).backgroundColor,
    }))
    const sea = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.backgroundColor = 'var(--ppt-sea-deep)'
      document.body.append(probe)
      const value = getComputedStyle(probe).backgroundColor
      probe.remove()
      return value
    })
    expect(info).toEqual({ height: 96, text: '', tabIndex: -1, hidden: 'true', children: 1, background: sea })

    await expect(page.locator(`${LIST} button`)).toHaveText(FUNCTION_NAMES)
    await expect(page.locator(ENTRY)).toBeVisible()
    const order = await page.evaluate(([decoSelector, listSelector, entrySelector]) => {
      const top = selector => document.querySelector(selector).getBoundingClientRect()
      const header = document.querySelector('.ppt-map-topbar').getBoundingClientRect()
      return [header.bottom <= top(decoSelector).top, top(decoSelector).bottom <= top(listSelector).top, top(listSelector).bottom <= top(entrySelector).top]
    }, [DECO, LIST, ENTRY])
    expect(order).toEqual([true, true, true])

    // 鍵盤走一輪：頂列三個、清單九列、進班開關，沒有地圖按鈕、沒有停在裝飾帶
    const stops = await tabStops(page)
    expect(stops.filter(stop => /ppt-map-(building|plaza|deco)/.test(stop.className))).toEqual([])
    expect(stops.filter(stop => stop.className.includes('ppt-map-list__row')).map(stop => stop.text)).toEqual(FUNCTION_NAMES)
    expect(stops.at(-1).className).toBe('')
    expect(pageErrors).toEqual([])
  })
}

for (const width of [1024, 1180]) {
  test(`寬度 ${width}：有地圖區，沒有裝飾帶位置，清單在右邊`, async ({ page }) => {
    await openMapPage(page, width)
    await expect(page.locator(AREA)).toBeVisible()
    await expect(page.locator('.ppt-map-building:visible')).toHaveCount(9)
    await expect(page.locator(DECO)).toBeHidden()
    const map = await page.locator(AREA).boundingBox()
    const list = await page.locator(LIST).boundingBox()
    expect(list.x).toBeGreaterThan(map.x + map.width)
    expect(list.width).toBe(260)
  })
}

test('跨過 1024 縮放：寬變窄時地圖換成裝飾帶位置，再放寬換回地圖', async ({ page }) => {
  await openMapPage(page, 1180)
  await expect(page.locator(AREA)).toBeVisible()
  await page.setViewportSize({ width: 1000, height: 900 })
  await expect(page.locator(AREA)).toBeHidden()
  await expect(page.locator(DECO)).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(page.locator(AREA)).toBeVisible()
  await expect(page.locator(DECO)).toBeHidden()
})
