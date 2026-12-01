import { expect, test } from '@playwright/test'
import { seedDeliveryIssue } from './delivery-fixture.js'

// 小鎮地圖頁的地圖區與整頁：九顆有名牌的按鈕與廣場、三級尺寸、入口接到同一個目的地、
// 尺寸與字、對外請求、減少動態、圖層限制、畫面文字、焦點框。狀態一律經測試入口（window.__pptTest）帶入。
const READY = '.ppt-app[data-app-status="ready"]'
const AREA = '.ppt-map-area'
const BUILDINGS = `${AREA} .ppt-map-building`
const NAMEPLATES = `${AREA} .ppt-map-nameplate`
const PLAZA = `${AREA} .ppt-map-plaza`
const ROWS = '.ppt-map-list button'
const TOPBAR = '.ppt-map-topbar'
const FUNCTIONS = [
  ['tasks', '任務總覽', [12, 16]], ['history', '村莊歷史', [33, 11]], ['shop', '橘喵商店', [54, 14]],
  ['wealth', '財富榜', [73, 22]], ['tools', '課堂法寶', [15, 42]], ['seating', '座位表', [72, 48]],
  ['squads', '小隊管理', [18, 68]], ['comments', '評語助手', [40, 72]], ['settings', '村莊設定', [62, 70]],
]
const ILLUSTRATED_BOXES = {
  1024: {
    tasks: [[82.546875,62.375,118,86.359375], [104.546875,62.375,74,20]],
    history: [[227.03125,30.546875,118,95.453125], [249.03125,30.546875,74,20]],
    shop: [[371.515625,44.59375,118,95.34375], [393.515625,44.59375,74,20]],
    wealth: [[502.234375,74.09375,118,102.21875], [531.734375,74.09375,59,20]],
    tools: [[103.1875,160.984375,118,105.953125], [125.1875,160.984375,74,20]],
    seating: [[495.359375,205.390625,118,89.109375], [524.859375,205.390625,59,20]],
    squads: [[123.828125,293.046875,118,92.375], [145.828125,293.046875,74,20]],
    comments: [[275.1875,313.546875,118,90.0625], [297.1875,313.546875,74,20]],
    settings: [[426.546875,299.328125,118,94.890625], [448.546875,299.328125,74,20]],
    plaza: [[288.953125,181.84375,132,84], [315.953125,235.84375,78,22]],
  },
  1180: {
    tasks: [[101.265625,73.203125,118,100.046875], [123.265625,73.203125,74,20]],
    history: [[278.515625,34.15625,118,111.203125], [300.515625,34.15625,74,20]],
    shop: [[455.75,51.40625,123.9375,111.0625], [477.75,51.40625,74,20]],
    wealth: [[616.109375,87.5625,118,119.515625], [645.609375,87.5625,59,20]],
    tools: [[126.59375,194.1875,118,124.09375], [148.59375,194.1875,74,20]],
    seating: [[607.671875,248.703125,118.453125,103.40625], [637.171875,248.703125,59,20]],
    squads: [[151.90625,356.265625,118,107.421875], [173.90625,356.265625,74,20]],
    comments: [[337.59375,381.421875,118,104.59375], [359.59375,381.421875,74,20]],
    settings: [[523.265625,363.953125,118,110.53125], [545.265625,363.953125,74,20]],
    plaza: [[354.46875,223.125,132,84], [381.46875,277.125,78,22]],
  },
  1440: {
    tasks: [[132.46875,84.78125,118,124], [154.46875,85.78125,74,20]],
    history: [[362.84375,34.84375,119.46875,137.4375], [386.3125,34.84375,74,20]],
    shop: [[596.15625,57.390625,143.921875,137.25], [618.15625,57.390625,74,20]],
    wealth: [[805.90625,104.75,118,148.3125], [835.40625,104.75,59,20]],
    tools: [[165.59375,244.265625,118,154.296875], [187.59375,244.265625,74,20]],
    seating: [[791.28125,315.546875,140.40625,127.28125], [824.375,315.546875,59,20]],
    squads: [[188.65625,456.3125,145.96875,132.5], [220.71875,456.3125,74,20]],
    comments: [[441.59375,489.21875,118,128.796875], [463.59375,489.21875,74,20]],
    settings: [[682.40625,466.375,124.109375,136.546875], [706.46875,466.375,74,20]],
    plaza: [[463.671875,291.953125,132,87.03125], [490.671875,345.953125,78,22]],
  },
}

async function openMapPage(page, { width = 1180, height = 900 } = {}) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.mapPage))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await expect(page.locator('[data-page="map"]')).toHaveCount(1)
  return pageErrors
}

// 地圖區的內框（絕對定位的基準）與每顆按鈕、名牌的外框，都是視窗座標。
function measureArea(page) {
  return page.locator(AREA).evaluate(area => {
    const rect = element => {
      const box = element.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }
    }
    const outer = area.getBoundingClientRect()
    const inner = { x: outer.x + area.clientLeft, y: outer.y + area.clientTop, width: area.clientWidth, height: area.clientHeight }
    return {
      inner,
      buildings: [...area.querySelectorAll('.ppt-map-building')].map(button => ({
        code: button.dataset.pptFunction, name: button.textContent, box: rect(button), plate: rect(button.querySelector('.ppt-map-nameplate')),
      })),
      plaza: { box: rect(area.querySelector('.ppt-map-plaza')), plate: rect(area.querySelector('.ppt-map-plaza__name')) },
    }
  })
}

const overlaps = (a, b) => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom

const HIT_BOXES_1180 = {
  tasks: [101.265625, 73.203125, 118, 100.046875],
  history: [278.515625, 34.15625, 118, 111.203125],
  shop: [455.75, 51.40625, 123.9375, 111.0625],
  wealth: [616.109375, 87.5625, 118, 119.515625],
  tools: [126.59375, 194.1875, 118, 124.09375],
  seating: [607.671875, 248.703125, 118.453125, 103.40625],
  squads: [151.90625, 356.265625, 118, 107.421875],
  comments: [337.59375, 381.421875, 118, 104.59375],
  settings: [523.265625, 363.953125, 118, 110.53125],
  plaza: [354.46875, 223.125, 132, 84],
}

test('插畫版 1180 的九棟名牌照核准位置', async ({ page }) => {
  await openMapPage(page)
  const { inner, buildings } = await measureArea(page)
  expect(buildings.map(({ plate }) => plate.y - inner.y)).toEqual([73.203125, 34.15625, 51.40625, 87.5625, 194.1875, 248.703125, 356.265625, 381.421875, 363.953125])
})

test('插畫版 1180 的十個命中區照核准位置且互不重疊', async ({ page }) => {
  await openMapPage(page)
  const { inner, buildings, plaza } = await measureArea(page)
  const boxes = [...buildings, { code: 'plaza', ...plaza }]
  for (const [{ code, box }, index] of boxes.map((entry, index) => [entry, index])) {
    expect([box.x - inner.x, box.y - inner.y, box.width, box.height], code).toEqual(HIT_BOXES_1180[code])
    for (const other of boxes.slice(index + 1)) expect(overlaps(box, other.box), code + ' / ' + other.code).toBe(false)
  }
})

for (const width of [1024, 1180, 1440]) {
  test(`地圖區（寬度 ${width}）：九顆按鈕與廣場照插畫版面表，按鈕兩兩不重疊、名牌兩兩不重疊`, async ({ page }) => {
    await openMapPage(page, { width })
    const { inner, buildings, plaza } = await measureArea(page)
    const expected = ILLUSTRATED_BOXES[width]
    expect(inner.width / inner.height).toBeCloseTo(816 / 540, 2)
    expect(buildings.map(item => [item.code, item.name])).toEqual(FUNCTIONS.map(([code, name]) => [code, name]))
    const relativeBox = ({ x, y, width, height }) => [x - inner.x, y - inner.y, width, height]
    for (const { code, box, plate } of [...buildings, { code: 'plaza', ...plaza }]) {
      const [hitBox, nameplateBox] = expected[code]
      expect(relativeBox(box), code + ' 命中區').toEqual(hitBox)
      expect(relativeBox(plate), code + ' 名牌').toEqual(nameplateBox)
    }

    const boxes = [...buildings.map(item => item.box), plaza.box]
    const plates = [...buildings.map(item => item.plate), plaza.plate]
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlaps(boxes[i], boxes[j]), `按鈕 ${i} 與 ${j}`).toBe(false)
        expect(overlaps(plates[i], plates[j]), `名牌 ${i} 與 ${j}`).toBe(false)
      }
    }
    // 按鈕都在地圖區裡面
    for (const item of boxes) {
      expect(item.x).toBeGreaterThanOrEqual(inner.x)
      expect(item.right).toBeLessThanOrEqual(inner.x + inner.width)
      expect(item.y).toBeGreaterThanOrEqual(inner.y)
      expect(item.bottom).toBeLessThanOrEqual(inner.y + inner.height)
    }
  })
}

test('地圖區的外觀：海色底、岸線色框、圓角，入口各有一張正確的圖且沒有 SVG', async ({ page }) => {
  await openMapPage(page)
  await expect(page.locator(`${AREA} img`)).toHaveCount(11)
  const look = await page.locator(AREA).evaluate(area => {
    const probe = document.createElement('div')
    document.body.append(probe)
    probe.style.cssText = 'border: 1px solid var(--ppt-shore); background-color: var(--ppt-sea-deep); border-radius: var(--ppt-r-3)'
    const want = getComputedStyle(probe)
    const style = getComputedStyle(area)
    const result = {
      background: [style.backgroundColor, want.backgroundColor], border: [style.borderTopColor, want.borderTopColor],
      radius: [style.borderTopLeftRadius, want.borderTopLeftRadius], image: style.backgroundImage,
      svg: area.querySelectorAll('svg').length,
    }
    probe.remove()
    return result
  })
  expect(look.background[0]).toBe(look.background[1])
  expect(look.border[0]).toBe(look.border[1])
  expect(look.radius[0]).toBe(look.radius[1])
  expect(look.image).toBe('none')
  expect(look.svg).toBe(0)
  for (const [code] of [...FUNCTIONS, ['plaza']]) {
    const entry = code === 'plaza' ? PLAZA : `${BUILDINGS}[data-ppt-function="${code}"]`
    const image = page.locator(`${entry} img`)
    await expect(image).toHaveCount(1)
    expect(await image.evaluate(async img => {
      await img.decode()
      return img.currentSrc
    })).toMatch(new RegExp(`/${code}-[12]x-[\\w-]+\\.webp$`))
  }
})

const openedPage = page => page.locator('[data-page]').getAttribute('data-page')
const dialogKeys = page => page.evaluate(() => window.__pptTest.mapPage.dialogKeys())

async function press(page, locator, how) {
  if (how === '滑鼠') {
    await locator.click()
    return
  }
  await locator.focus()
  await page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space')
}

test('入口接到同一個目的地（寬度 1180）：地圖九顆、清單九列各用滑鼠點一次、用鍵盤按一次，開出標題等於功能名稱的視窗，頁面仍是小鎮地圖，關閉後焦點回到按的那一顆', async ({ page }) => {
  const pageErrors = await openMapPage(page)
  const dialogs = page.locator('[role="dialog"]')
  for (const [group, selector] of [['地圖', BUILDINGS], ['清單', ROWS]]) {
    for (const [index, [code, name]] of FUNCTIONS.entries()) {
      const entry = page.locator(selector).nth(index)
      for (const how of ['滑鼠', index % 2 === 0 ? 'Enter' : '空白鍵']) {
        const label = `${group}「${name}」（${how}）`
        await press(page, entry, how)
        await expect(dialogs, label).toHaveCount(1)
        await expect(dialogs.locator('h2'), label).toHaveText(name)
        expect(await dialogKeys(page), label).toEqual([`function:${code}`])
        expect(await openedPage(page), label).toBe('map')
        await page.keyboard.press('Escape')
        await expect(dialogs).toHaveCount(0)
        await expect(entry, `${label} 關閉後的焦點`).toBeFocused()
      }
    }
  }
  expect(pageErrors).toEqual([])
})

for (const how of ['滑鼠', 'Enter', '空白鍵']) {
  test(`入口接到同一個目的地（寬度 1180，${how}）：廣場與頂列「進入小鎮」切到工作畫面，「返回列表」離開班級`, async ({ page }) => {
    const pageErrors = await openMapPage(page)
    for (const [label, selector] of [['廣場', PLAZA], ['頂列進入小鎮', `${TOPBAR} button:has-text("進入小鎮")`]]) {
      await press(page, page.locator(selector), how)
      await expect(page.locator('[data-page]'), label).toHaveAttribute('data-page', 'work')
      await expect(page.locator('[role="dialog"]')).toHaveCount(0)
      const focus = await page.evaluate(() => document.activeElement?.tagName ?? '')
      test.info().annotations.push({ type: '焦點落點', description: `${label}（${how}）之後：${focus}` })
      await page.evaluate(() => window.__pptTest.shell.navigate('map'))
      await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
    }
    await press(page, page.locator(`${TOPBAR} button:has-text("返回列表")`), how)
    await expect(page.locator('[data-page]')).toHaveCount(0)
    await expect(page.locator('[data-sync-kind]')).toHaveCount(0)
    expect(pageErrors).toEqual([])
  })
}

async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

// 這一包做的可點元件：頂列、地圖區、清單、進班開關（勾選框連同標籤算一個）。
async function smallClickables(page) {
  return page.evaluate(() => {
    const roots = document.querySelectorAll('.ppt-map-topbar, .ppt-map-page')
    const targets = [...roots].flatMap(root => [...root.querySelectorAll('button, label, a[href]')])
    return targets.filter(element => element.getClientRects().length > 0)
      .map(element => ({ text: element.textContent.trim(), rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width < 44 || rect.height < 44)
      .map(({ text, rect }) => `${text}：${rect.width}×${rect.height}`)
  })
}

async function textBelow12(page) {
  return page.evaluate(() => {
    const small = []
    let checked = 0
    const walker = document.createTreeWalker(document.querySelector('.ppt-app'), NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (!node.textContent.trim() || !node.parentElement.getClientRects().length) continue
      checked++
      const size = parseFloat(getComputedStyle(node.parentElement).fontSize)
      if (size < 12) small.push(`${node.textContent.trim()}：${size}px`)
    }
    return { checked, small }
  })
}

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`尺寸與字（寬度 ${width}）：可點元件不小於 44 見方，字不小於 12 像素，整頁沒有水平捲動`, async ({ page }) => {
    await openMapPage(page, { width })
    expect(await smallClickables(page)).toEqual([])
    const text = await textBelow12(page)
    // 頂列 4 段、清單 10 段、進班開關 1 段；寬的時候另有地圖上的 10 個名牌。
    expect(text.checked).toBeGreaterThanOrEqual(width >= 1024 ? 25 : 15)
    expect(text.small).toEqual([])
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    // 有橫幅時也一樣
    await seedDeliveryIssue(page)
    await expect(page.locator('[data-banner="issue"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect(await smallClickables(page)).toEqual([])
  })
}

function foreignRequests(urls, origin) {
  return urls.filter(url => !url.startsWith('data:') && !url.startsWith('blob:') && new URL(url).origin !== origin)
}

test('對外請求 0：開頁、進班、逐一點入口、開關視窗、勾進班開關，請求全部是同一個來源', async ({ page, baseURL }) => {
  const urls = []
  page.on('request', request => urls.push(request.url()))
  await openMapPage(page)
  const dialogs = page.locator('[role="dialog"]')
  for (const selector of [BUILDINGS, ROWS]) {
    for (let index = 0; index < 9; index++) {
      await page.locator(selector).nth(index).click()
      await expect(dialogs).toHaveCount(1)
      await page.keyboard.press('Escape')
      await expect(dialogs).toHaveCount(0)
    }
  }
  await page.locator('.ppt-map-entry input').check()
  await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('work')
  await page.locator('.ppt-map-entry input').uncheck()
  await page.locator(PLAZA).click()
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await page.evaluate(() => window.__pptTest.mapPage.reenter())
  await page.locator(`${TOPBAR} button:has-text("返回列表")`).click()
  await expect(page.locator('[data-page]')).toHaveCount(0)
  expect(urls.some(url => /\.png(?:\?|$)/.test(url))).toBe(true)
  expect(foreignRequests(urls, new URL(baseURL).origin)).toEqual([])
})

async function motionDurations(page) {
  return page.evaluate(() => {
    const seconds = value => value.split(',').map(part => parseFloat(part) || 0)
    const values = []
    for (const element of document.querySelectorAll('.ppt-map-topbar, .ppt-map-topbar *, .ppt-map-page, .ppt-map-page *')) {
      const style = getComputedStyle(element)
      values.push(...seconds(style.animationDuration), ...seconds(style.transitionDuration))
    }
    return values
  })
}

test('減少動態：開了減少動態時，這一包的轉場與滑過效果時間都是 0', async ({ page }) => {
  await openMapPage(page)
  // 對照組：平常有轉場，避免下面的檢查空過。
  expect((await motionDurations(page)).some(value => value > 0)).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const selector of [BUILDINGS, ROWS, PLAZA, `${TOPBAR} button`]) await page.locator(selector).first().hover()
  const durations = await motionDurations(page)
  expect(durations.length).toBeGreaterThan(0)
  expect(durations.filter(value => value > 0)).toEqual([])
})

const LAYER_PROPERTIES = ['z-index', 'opacity', 'filter', 'transform', 'isolation', 'mix-blend-mode', 'will-change']
const LAYER_DEFAULTS = { 'z-index': 'auto', opacity: '1', filter: 'none', transform: 'none', isolation: 'auto', 'mix-blend-mode': 'normal', 'will-change': 'auto' }

async function layerStyles(page) {
  return page.evaluate(([selectors, properties]) => document.querySelectorAll(selectors).length === 0 ? null
    : [...document.querySelectorAll(selectors)].map(element => {
      const style = getComputedStyle(element)
      return { name: `${element.className}:${element.textContent.trim().slice(0, 4)}`, values: Object.fromEntries(properties.map(name => [name, style.getPropertyValue(name)])) }
    }), [`${AREA}, ${BUILDINGS}, ${NAMEPLATES}, ${PLAZA}, ${PLAZA} .ppt-map-plaza__name`, LAYER_PROPERTIES])
}

test('圖層限制：地圖區、九顆按鈕、名牌、廣場沒有會自成圖層的樣式（平常、滑過、鍵盤焦點都一樣）', async ({ page }) => {
  await openMapPage(page)
  const check = async state => {
    const styles = await layerStyles(page)
    expect(styles.length, state).toBe(1 + 9 + 9 + 2)
    for (const { name, values } of styles) expect(values, `${state}：${name}`).toEqual(LAYER_DEFAULTS)
  }
  await check('平常')
  await page.locator(BUILDINGS).first().hover()
  await page.locator(PLAZA).hover()
  await check('滑過')
  await page.locator(BUILDINGS).nth(3).focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await check('鍵盤焦點')
})

// 畫面上的字（含按鈕的提示文字與唸出的名稱）。說明句、預留字樣、圖例、版本名稱都不應該出現。
async function screenText(page) {
  return page.evaluate(() => {
    const roots = [...document.querySelectorAll('.ppt-map-topbar, .ppt-map-page')]
    const texts = []
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        if (node.textContent.trim() && node.parentElement.getClientRects().length) texts.push(node.textContent.trim())
      }
    }
    const attributes = roots.flatMap(root => [...root.querySelectorAll('[title], [aria-label], [alt]')]
      .flatMap(element => ['title', 'aria-label', 'alt'].map(name => element.getAttribute(name)).filter(Boolean)))
    return { texts, attributes }
  })
}

test('畫面文字：只有操作必需的字，沒有說明句、預留字樣、圖例、版本名稱', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-15T09:00:00+08:00'))
  await openMapPage(page)
  const names = FUNCTIONS.map(([, name]) => name)
  await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('已同步')
  const { texts, attributes } = await screenText(page)
  expect(texts).toEqual([
    '測試班', '2026/11/15', '✓', '已同步', '進入小鎮', '返回列表',
    ...names, '進入小鎮',
    '功能', ...names,
    '下次直接進工作畫面',
  ])
  expect(attributes.sort()).toEqual(['測試班', '返回村莊列表'].sort())
  const all = [...texts, ...attributes].join('｜')
  for (const word of ['施工中', '預留', '圖例', '版本', '視窗', '廣場', '中央', '到工作畫面', '等同', '說明', '這台裝置']) {
    expect(all, word).not.toContain(word)
  }
})

test('焦點：頂列以下的元件照舊用全站的焦點框', async ({ page }) => {
  await openMapPage(page)
  const outer = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.outlineColor = 'var(--ppt-focus-outer)'
    document.body.append(probe)
    const value = getComputedStyle(probe).outlineColor
    probe.remove()
    return value
  })
  const targets = [BUILDINGS, PLAZA, ROWS, '.ppt-map-entry input']
  for (const selector of targets) {
    const element = page.locator(selector).first()
    await element.focus()
    // 用鍵盤離開再回來，焦點框才會照鍵盤的樣子畫
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(element).toBeFocused()
    const isEntry = selector === '.ppt-map-entry input'
    const ring = await element.evaluate((node, isEntry) => {
      const target = isEntry ? node.closest('label') : node
      const style = getComputedStyle(target)
      if (!isEntry) return { color: style.outlineColor, style: style.outlineStyle }
      const probe = document.createElement('div')
      probe.hidden = true
      probe.style.outlineColor = 'var(--ppt-button-focus)'
      target.append(probe)
      const expectedColor = getComputedStyle(probe).outlineColor
      probe.remove()
      return { color: style.outlineColor, style: style.outlineStyle, width: style.outlineWidth, offset: style.outlineOffset, expectedColor }
    }, isEntry)
    if (isEntry) {
      const { expectedColor, ...appearance } = ring
      expect(appearance, selector).toEqual({ color: expectedColor, style: 'solid', width: '2px', offset: '3px' })
    } else {
      expect(ring, selector).toEqual({ color: outer, style: 'solid' })
    }
  }
})
