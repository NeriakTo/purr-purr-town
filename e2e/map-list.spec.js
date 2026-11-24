import { expect, test } from '@playwright/test'

// 小鎮地圖頁的功能清單、進班開關與立體小圖。狀態一律經測試入口（window.__pptTest）帶入。
const READY = '.ppt-app[data-app-status="ready"]'
const LIST = '.ppt-map-list'
const ROWS = `${LIST} button`
const ENTRY = '.ppt-map-entry'
const CHECKBOX = `${ENTRY} input[type="checkbox"]`
const FUNCTION_NAMES = ['任務總覽', '村莊歷史', '橘喵商店', '財富榜', '課堂法寶', '座位表', '小隊管理', '評語助手', '村莊設定']
const FUNCTION_CODES = ['tasks', 'history', 'shop', 'wealth', 'tools', 'seating', 'squads', 'comments', 'settings']

async function openMapPage(page, { width = 1180, path = './' } = {}) {
  await page.setViewportSize({ width, height: 900 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(path)
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.mapPage))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await expect(page.locator('[data-page="map"]')).toHaveCount(1)
  return pageErrors
}

test('功能清單：標題「功能」，九列順序和功能代號表相同，每列是 36×26 的立體小圖加功能名稱、高 48', async ({ page }) => {
  const pageErrors = await openMapPage(page)
  await expect(page.locator(`${LIST} h2`)).toHaveText('功能')
  await expect(page.locator(ROWS)).toHaveText(FUNCTION_NAMES)
  const rows = await page.locator(ROWS).evaluateAll(buttons => buttons.map(button => {
    const icon = button.querySelector('.ppt-icon').getBoundingClientRect()
    return { height: button.getBoundingClientRect().height, icon: [icon.width, icon.height] }
  }))
  for (const row of rows) expect(row).toEqual({ height: 48, icon: [36, 26] })
  expect(pageErrors).toEqual([])
})

test('功能清單：每列用滑鼠點與用鍵盤 Enter 各開一次，視窗標題等於功能名稱、經功能代號開出，關閉後焦點回到那一列，頁面仍是小鎮地圖', async ({ page }) => {
  const pageErrors = await openMapPage(page)
  const dialogs = page.locator('[role="dialog"]')
  for (const [index, name] of FUNCTION_NAMES.entries()) {
    const row = page.locator(ROWS).nth(index)
    for (const how of ['滑鼠', 'Enter']) {
      if (how === '滑鼠') await row.click()
      else {
        await row.focus()
        await page.keyboard.press('Enter')
      }
      await expect(dialogs, `${name}（${how}）`).toHaveCount(1)
      await expect(dialogs.locator('h2')).toHaveText(name)
      expect(await page.evaluate(() => window.__pptTest.mapPage.dialogKeys())).toEqual([`function:${FUNCTION_CODES[index]}`])
      await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
      await page.keyboard.press('Escape')
      await expect(dialogs).toHaveCount(0)
      await expect(row, `${name}（${how}）關閉後的焦點`).toBeFocused()
    }
  }
  expect(pageErrors).toEqual([])
})

test('立體小圖（像素比 1）：載 1 倍的檔，清單 36×26、返回列表 18×20', async ({ page }) => {
  await openMapPage(page)
  const loaded = await loadedIcons(page)
  expect(loaded.map(item => parseFile(item.file))).toEqual([...FUNCTION_CODES, 'back-to-list'].map(code => [code, undefined]))
  expect(loaded.map(item => item.size)).toEqual([...Array(9).fill([36, 26]), [18, 20]])
})

test('立體小圖（像素比 2）：載 2 倍的檔，顯示尺寸不變', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ deviceScaleFactor: 2, baseURL })
  const page = await context.newPage()
  await openMapPage(page)
  const loaded = await loadedIcons(page)
  expect(loaded.map(item => parseFile(item.file))).toEqual([...FUNCTION_CODES, 'back-to-list'].map(code => [code, '@2x']))
  expect(loaded.map(item => item.size)).toEqual([...Array(9).fill([36, 26]), [18, 20]])
  await context.close()
})

test('立體小圖：圖片請求被攔下時格子寬高不變、沒有破圖、旁邊的文字還在', async ({ page }) => {
  await page.route(/\.png(?:\?|$)/, route => route.abort())
  await openMapPage(page)
  const cells = ICON_SELECTORS.map(selector => page.locator(selector))
  await expect(cells[0]).toHaveCount(9)
  await expect(cells[1]).toHaveCount(1)
  for (const locator of cells) await expect(locator.locator('img')).toHaveCount(0)
  const size = list => list.map(cell => [cell.getBoundingClientRect().width, cell.getBoundingClientRect().height])
  const sizes = (await Promise.all(cells.map(locator => locator.evaluateAll(size)))).flat()
  expect(sizes).toEqual([...Array(9).fill([36, 26]), [18, 20]])
  await expect(page.locator(ROWS)).toHaveText(FUNCTION_NAMES)
  await expect(page.locator('.ppt-map-topbar button', { hasText: '返回列表' })).toBeVisible()
  const brokenImages = await page.evaluate(() => [...document.images]
    .filter(image => image.complete && image.naturalWidth === 0 && image.getClientRects().length > 0).length)
  expect(brokenImages).toBe(0)
  for (const row of await page.locator(ROWS).all()) expect((await row.boundingBox()).height).toBe(48)
})

// 清單九張在前、頂列返回列表那張在後（文件順序是頂列在前，這裡照功能代號表的順序排）。
const ICON_SELECTORS = [`${LIST} .ppt-icon`, '.ppt-map-topbar .ppt-icon']

async function loadedIcons(page) {
  const images = ICON_SELECTORS.map(selector => page.locator(`${selector} img`))
  await expect(images[0]).toHaveCount(9)
  await expect(images[1]).toHaveCount(1)
  const read = list => list.map(image => ({
    complete: image.complete && image.naturalWidth > 0,
    file: new URL(image.currentSrc || image.src).pathname.split('/').pop(),
    size: [image.getBoundingClientRect().width, image.getBoundingClientRect().height],
  }))
  await expect.poll(async () => (await Promise.all(images.map(locator => locator.evaluateAll(read)))).flat().every(item => item.complete)).toBe(true)
  return (await Promise.all(images.map(locator => locator.evaluateAll(read)))).flat()
}

// 建置後的檔名是「代號（@2x）-雜湊.png」，雜湊固定 8 個字元。
const parseFile = file => file.match(/^([a-z-]+?)(@2x)?-[\w-]{8}\.png$/)?.slice(1, 3) ?? [file, undefined]

const reenter = page => page.evaluate(() => window.__pptTest.mapPage.reenter())

test('進班開關：預設不勾；勾選後經進班函式重新進班直接到工作畫面，取消勾選後重新進班回到地圖', async ({ page }) => {
  const pageErrors = await openMapPage(page)
  const checkbox = page.locator(CHECKBOX)
  await expect(page.locator(ENTRY)).toHaveText('下次直接進工作畫面')
  await expect(checkbox).not.toBeChecked()
  expect(await reenter(page)).toBe('map')
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')

  await page.locator(CHECKBOX).check()
  await expect(checkbox).toBeChecked()
  await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('work')
  expect(await reenter(page)).toBe('work')
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')

  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(page.locator(CHECKBOX)).toBeChecked()
  await page.locator(CHECKBOX).uncheck()
  await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('map')
  expect(await reenter(page)).toBe('map')
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  await expect(page.locator(CHECKBOX)).not.toBeChecked()
  expect(pageErrors).toEqual([])
})

test('進班開關：按標籤文字也能切換；重新整理頁面再進班，勾選狀態還在、直接到工作畫面', async ({ page }) => {
  await openMapPage(page)
  await page.locator(`${ENTRY} label`).getByText('下次直接進工作畫面').click()
  await expect(page.locator(CHECKBOX)).toBeChecked()
  await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('work')

  await page.reload()
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.mapPage))
  expect(await reenter(page)).toBe('work')
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(page.locator(CHECKBOX)).toBeChecked()
})

test('進班開關：勾選框連同標籤的可點範圍不小於 44 見方，字不小於 12 像素', async ({ page }) => {
  await openMapPage(page)
  const label = await page.locator(`${ENTRY} label`).boundingBox()
  expect(label.width).toBeGreaterThanOrEqual(44)
  expect(label.height).toBeGreaterThanOrEqual(44)
  const size = await page.locator(`${ENTRY} label`).evaluate(element => parseFloat(getComputedStyle(element).fontSize))
  expect(size).toBeGreaterThanOrEqual(12)
})
