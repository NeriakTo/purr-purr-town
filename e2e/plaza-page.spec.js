import { seedDeliveryIssue } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'

// 村民廣場放進工作畫面之後的整頁檢查：首屏位置、頭像請求、可點範圍與字、立體小圖與動態、畫面文字。
// 都等村民卡出現後才量。狀態一律經測試入口（window.__pptTest）帶入。
const READY = '.ppt-app[data-app-status="ready"]'
const PLAZA = '.ppt-plaza'

async function openWorkPage(page, { width = 1180, height = 900, path = './' } = {}) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(path)
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.plaza))
  if (path === './') await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  await page.mouse.move(0, 0)
  return pageErrors
}

// 在家自學、轉出、封存各一位，兩條收合列都展開：村民廣場所有種類的元件都在畫面上。
async function showEverything(page) {
  await page.evaluate(async () => {
    const { plaza, workPage } = window.__pptTest
    await workPage.seedTodayTasks([{ counts: { on_time: 10, late: 2, missing: 2 } }])
    await plaza.updateStudent(6, { enrollment_status: 'home_study' })
    await plaza.updateStudent(7, { enrollment_status: 'transferred' })
    await plaza.updateStudent(8, { enrollment_status: 'archived' })
  })
  for (const name of [/^在家自學 1 人/, /^轉出與封存 2 人/]) await page.getByRole('button', { name }).click()
  await expect(page.locator('.ppt-plaza-folded .ppt-plaza-card')).toHaveCount(3)
}

for (const [width, height, minimum] of [[1180, 820, 12], [1440, 900, 16]]) {
  test(`首屏（${width}×${height}，沒有橫幅、捲動位置 0、25 人）：第 1 位村民卡頂端不大於 293，完整看得到的村民卡不少於 ${minimum} 張`, async ({ page }) => {
    await openWorkPage(page, { width, height })
    await expect(page.locator('[data-banner]')).toHaveCount(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await expect(page.locator('.ppt-plaza-card')).toHaveCount(25)
    const measured = await page.locator('.ppt-plaza-card').evaluateAll((cards, viewport) => {
      const rects = cards.map(card => card.getBoundingClientRect())
      return {
        firstTop: rects[0].top,
        full: rects.filter(rect => rect.top >= 0 && rect.left >= 0 && rect.bottom <= viewport.height && rect.right <= viewport.width).length,
      }
    }, { width, height })
    expect(measured.firstTop).toBeLessThanOrEqual(293)
    expect(measured.full).toBeGreaterThanOrEqual(minimum)
  })
}

// 地圖建築、底圖及裝飾帶是已知圖檔，其他 WebP 均納入頭像檢查。
const MAP_ARTWORK = /\/(?:(tasks|history|shop|wealth|tools|seating|squads|comments|settings|plaza)-[12]x-[\w-]+|(?:island-1024-2x|island-1180-2x|island-1440-2x|band-1x|band-2x)-[\w-]{8})\.webp$/
const isAvatarImage = url => url.startsWith('data:image/webp') || (!url.startsWith('data:') && new URL(url).pathname.endsWith('.webp') && !MAP_ARTWORK.test(new URL(url).pathname))

test.describe('像素比 2', () => {
  test.use({ deviceScaleFactor: 2 })

  test('頭像請求：地圖頁沒有；切到工作畫面後全部同一來源、不內嵌，只有 -80 的檔，種類恰好是畫面上村民卡用到的 25 種', async ({ page, baseURL }) => {
    const origin = new URL(baseURL).origin
    const urls = []
    page.on('request', request => urls.push(request.url()))
    await page.goto('./?demo=1')
    await page.locator(READY).waitFor({ state: 'attached' })
    await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
    await expect(page.locator('[data-page="map"]')).toHaveCount(1)
    expect(urls.filter(isAvatarImage)).toEqual([])
    await page.evaluate(() => window.__pptTest.shell.navigate('work'))
    await expect(page.locator('.ppt-plaza-card .ppt-avatar img').first()).toBeVisible()
    await page.waitForFunction(() => [...document.querySelectorAll('.ppt-plaza-card .ppt-avatar img')].every(img => img.complete))
    const used = await page.locator('.ppt-plaza-card .ppt-avatar[data-avatar]').evaluateAll(cells => [...new Set(cells.map(cell => cell.dataset.avatar))].sort())
    expect(used).toHaveLength(25)
    const requested = urls.filter(isAvatarImage)
    for (const url of requested) expect(url).toMatch(new RegExp(`^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/assets/[a-z_]+-80-[\\w-]+\\.webp$`))
    expect([...new Set(requested.map(url => /\/assets\/([a-z_]+)-80-/.exec(url)[1]))].sort()).toEqual(used)
    const shown = await page.locator('.ppt-plaza-card .ppt-avatar img').first().evaluate(img => img.currentSrc)
    expect(shown).toMatch(/-80-[\w-]+\.webp$/)
  })

  test('立體小圖：像素比 2 載 @2x 檔', async ({ page }) => {
    await openWorkPage(page)
    await showEverything(page)
    for (const selector of ['.ppt-plaza__heading img', '.ppt-plaza-mark--home img']) {
      await page.waitForFunction(target => document.querySelector(target)?.complete, selector)
      expect(await page.locator(selector).evaluate(img => img.currentSrc), selector).toMatch(/@2x-[\w-]+\.png$/)
    }
  })
})

test('立體小圖：像素比 1 載 1 倍檔，村民廣場 20×20、在家自學 16×16；圖片請求被攔下時格子寬高不變、沒有破圖、字還在', async ({ page, context }) => {
  await openWorkPage(page)
  await showEverything(page)
  const icons = { '.ppt-plaza__heading .ppt-icon': 20, '.ppt-plaza-mark--home .ppt-icon': 16 }
  for (const [selector, size] of Object.entries(icons)) {
    await page.waitForFunction(target => document.querySelector(`${target} img`)?.complete, selector)
    const info = await page.locator(selector).evaluate(element => ({ ...element.getBoundingClientRect().toJSON(), src: element.querySelector('img').currentSrc }))
    expect(info).toMatchObject({ width: size, height: size })
    expect(info.src).toMatch(/\/assets\/(village-plaza|home-study)-[\w-]+\.png$/)
  }

  const blocked = await context.newPage()
  let aborted = 0
  await blocked.route(/\/assets\/(village-plaza|home-study)/, route => { aborted += 1; return route.abort() })
  await openWorkPage(blocked)
  await showEverything(blocked)
  await expect(blocked.locator(`${PLAZA} .ppt-icon img`)).toHaveCount(0)
  expect(aborted).toBeGreaterThanOrEqual(2)
  for (const [selector, size] of Object.entries(icons)) {
    expect(await blocked.locator(selector).evaluate(element => element.getBoundingClientRect().toJSON())).toMatchObject({ width: size, height: size })
  }
  await expect(blocked.locator('.ppt-plaza__heading')).toHaveText('村民廣場')
})

test('動態：減少動態時村民廣場所有元件的轉場與動畫時間都是 0；卡片與頭像沒有滑過放大之類的動態', async ({ page }) => {
  await openWorkPage(page)
  await showEverything(page)
  const durations = scope => page.locator(scope).evaluateAll(roots => roots.flatMap(root => [root, ...root.querySelectorAll('*')]).flatMap(element => {
    const style = getComputedStyle(element)
    return [...style.animationDuration.split(','), ...style.transitionDuration.split(',')].map(value => parseFloat(value) || 0)
  }))
  // 平常就沒有轉場（不靠減少動態），開了減少動態也一樣
  expect((await durations(PLAZA)).filter(value => value > 0)).toEqual([])
  const card = page.locator('.ppt-plaza-card').first()
  await card.hover()
  expect(await card.evaluate(element => [getComputedStyle(element).transform, getComputedStyle(element.querySelector('.ppt-avatar')).transform, getComputedStyle(element.querySelector('.ppt-avatar img')).transform]))
    .toEqual(['none', 'none', 'none'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await card.hover()
  const all = await durations(PLAZA)
  expect(all.length).toBeGreaterThan(100)
  expect(all.filter(value => value > 0)).toEqual([])
})

async function smallClickables(page) {
  return page.locator(PLAZA).evaluate(root => [...root.querySelectorAll('button, a[href], input, label, [tabindex]:not([tabindex="-1"])')]
    .filter(element => element.getClientRects().length > 0)
    .map(element => ({ text: element.textContent.trim().slice(0, 8), rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width < 44 || rect.height < 44)
    .map(({ text, rect }) => `${text}：${rect.width}×${rect.height}`))
}

async function smallTexts(page) {
  return page.locator(PLAZA).evaluate(root => {
    const small = []
    let checked = 0
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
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

const horizontalOverflow = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`尺寸與字（寬度 ${width}）：村民廣場每個可點元件不小於 44 見方、字不小於 12 像素；整頁沒有水平捲動（有橫幅、有視窗開著時也一樣）`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width })
    await showEverything(page)
    expect(await smallClickables(page)).toEqual([])
    const text = await smallTexts(page)
    expect(text.checked).toBeGreaterThan(100)
    expect(text.small).toEqual([])
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await seedDeliveryIssue(page)
    await expect(page.locator('[data-banner="issue"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await page.locator('.ppt-plaza-card').first().click()
    await expect(page.locator('[role="dialog"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect(pageErrors).toEqual([])
  })
}

// 畫面文字的封閉清單：看得到的字、提示文字與按鈕名稱只能是這些，加上資料本身（姓名、組名、數字、餘額）。
const FIXED = ['村民廣場', '都完成', '有遲交', '未完成', '整天請假', '待收', '全員達成', '待分配', '新增村民']
const TITLES = ['開村民護照', '新增村民', '欠交', '待送', '在家自學', '今天的作業完成數', '餘額']
const MARK_NAMES = '(欠交|在家自學|待送|今天的作業完成數 \\d+/\\d+|餘額 \\d+\\S+)'

test('畫面文字：每一句都在封閉清單裡（加上姓名、組名、數字、餘額），沒有說明句、預留字樣、圖例、版本名稱、日期', async ({ page }) => {
  await openWorkPage(page)
  await showEverything(page)
  await page.evaluate(() => window.__pptTest.plaza.addConfirmation({ seat: 1, taskId: 'x' }))
  await expect(page.locator('.ppt-plaza-mark--proposal')).toHaveCount(0)
  await expect(page.locator('[data-ppt-count]')).toHaveCount(5)
  const collected = await page.locator(PLAZA).evaluate(root => {
    const texts = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) if (walker.currentNode.textContent.trim()) texts.push(walker.currentNode.textContent.trim())
    return {
      texts,
      titles: [...root.querySelectorAll('[title]')].map(element => element.getAttribute('title')),
      labels: [...root.querySelectorAll('[aria-label]')].map(element => element.getAttribute('aria-label')),
      names: [...root.querySelectorAll('.ppt-plaza-card__name')].map(element => element.textContent),
      groups: [...root.querySelectorAll('.ppt-plaza-squad__name')].map(element => element.textContent),
    }
  })
  const data = new Set([...collected.names, ...collected.groups])
  const allowed = text => FIXED.includes(text) || data.has(text) || /^\d+$/.test(text) || /^\d+%$/.test(text) || /^\d+\/\d+$/.test(text)
    || /^\d+ 人$/.test(text) || /^(在家自學|轉出與封存) \d+ 人$/.test(text) || /^\d+(💎|🐟|🍪)$/.test(text)
    || (text.startsWith('組長 ') && data.has(text.slice(3)))
  expect(collected.texts.filter(text => !allowed(text))).toEqual([])
  expect(collected.titles.filter(title => !TITLES.includes(title))).toEqual([])
  const labelPattern = new RegExp(`^\\d+號 (.+?)(，${MARK_NAMES})*$`)
  for (const label of collected.labels) {
    const match = labelPattern.exec(label)
    expect(match, label).not.toBeNull()
    expect(collected.names.some(name => label.startsWith(`${label.split('號 ')[0]}號 ${name}`)), label).toBe(true)
  }
  const everything = [...collected.texts, ...collected.titles, ...collected.labels].join('\n')
  expect(everything).not.toMatch(/預留|規則|說明|圖例|版本|階段|班級任務|\d{4}[/-]\d{1,2}[/-]\d{1,2}|：/)
})
