import { deliveryDetails, seedDeliveryIssue } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import { pinPrompt, saveTestPin, typeTestPin } from './pin-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

// 工作畫面頁首的入口與小圖：九顆功能鈕與返回列表經功能代號接到同一個目的地、地圖鈕切回地圖頁、PIN 已解鎖時可以鎖上；
// 立體小圖的 1 倍與 2 倍、圖載不到時的樣子；對外請求 0；減少動態；可點範圍與字的大小。
// 狀態一律經測試入口（window.__pptTest）帶入。
const READY = '.ppt-app[data-app-status="ready"]'
const HEADER = '.ppt-work-topbar'
const MAP_BUTTON = '.ppt-work-topbar__map'
const BUTTONS = '.ppt-work-topbar__nav > button'
const MENU_BUTTONS = '.ppt-work-topbar__menu button:visible'
const FUNCTION_CODES = ['tasks', 'history', 'shop', 'wealth', 'tools', 'seating', 'squads', 'comments', 'settings']
const FUNCTION_NAMES = ['任務總覽', '村莊歷史', '橘喵商店', '財富榜', '課堂法寶', '座位表', '小隊管理', '評語助手', '村莊設定']
const BUTTON_NAMES = ['任務總覽', '橘喵商店', '評語助手', '學生點收', '返回列表']
const MENU_NAMES = ['村莊歷史', '財富榜', '課堂法寶', '座位表', '小隊管理', '村莊設定']
const more = page => page.getByRole('button', { name: '更多功能', exact: true })
async function revealFunction(page, name) {
  const target = page.locator(HEADER).getByRole('button', { name, exact: true })
  if (!await target.isVisible()) await revealWorkFunctions(page)
  return target
}
const PRESSES = ['滑鼠', 'Enter', '空白鍵']

async function openEntry(page, { width = 1180, height = 900, path = './?demo=1' } = {}) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(path)
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.shell && window.__pptTest?.mapPage))
  return pageErrors
}

async function enterWork(page) {
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('[data-page="work"]')).toHaveCount(1)
}

async function openWorkPage(page, options) {
  const pageErrors = await openEntry(page, options)
  await enterWork(page)
  await saveTestPin(page)
  return pageErrors
}

async function press(page, locator, how) {
  if (how === '滑鼠') return locator.click()
  await locator.focus()
  return page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space')
}

const dialogKeys = page => page.evaluate(() => window.__pptTest.mapPage.dialogKeys())

test('九顆功能鈕：滑鼠、Enter、空白鍵各按一次，開出標題等於功能名稱的視窗、經功能代號開出，頁面仍是工作畫面，關閉後焦點回到那一顆', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const dialogs = page.locator('[role="dialog"]')
  for (const [index, name] of FUNCTION_NAMES.entries()) {
    for (const how of PRESSES) {
      const button = await revealFunction(page, name)
      await expect(button).toHaveAccessibleName(name)
      await press(page, button, how)
      await expect(dialogs, `${name}（${how}）`).toHaveCount(1)
      await expect(dialogs.locator('h2')).toHaveText(name)
      expect(await dialogKeys(page), `${name}（${how}）`).toEqual([`function:${FUNCTION_CODES[index]}`])
      await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
      if (how === '空白鍵') await dialogs.getByRole('button', { name: '關閉' }).click()
      else await page.keyboard.press('Escape')
      await expect(dialogs).toHaveCount(0)
      await expect(BUTTON_NAMES.includes(name) ? button : more(page), `${name}（${how}）關閉後的焦點`).toBeFocused()
    }
  }
  expect(pageErrors).toEqual([])
})

test('返回列表：滑鼠、Enter、空白鍵都離開班級；提示文字是「返回村莊列表」', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const back = page.getByRole('button', { name: '返回列表', exact: true })
  await expect(back).toHaveText('返回列表')
  await expect(back).toHaveAttribute('title', '返回村莊列表')
  for (const how of PRESSES) {
    await press(page, back, how)
    await expect(page.locator('[data-page]'), how).toHaveCount(0)
    await expect(page.locator(HEADER), how).toHaveCount(0)
    await expect(page.locator('[data-sync-kind]'), how).toHaveCount(0)
    await page.evaluate(() => window.__pptTest.demoClass.enter())
    await expect(pinPrompt(page)).toHaveCount(0)
    await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  }
  expect(pageErrors).toEqual([])
})

test('地圖鈕：滑鼠、Enter、空白鍵都切到小鎮地圖頁；提示文字是「回到小鎮地圖」', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  for (const how of PRESSES) {
    const mapButton = page.locator(MAP_BUTTON)
    await expect(mapButton).toHaveAccessibleName('回到小鎮地圖')
    await expect(mapButton).toHaveAttribute('title', '回到小鎮地圖')
    await press(page, mapButton, how)
    await expect(page.locator('[data-page]'), how).toHaveAttribute('data-page', 'map')
    expect(await dialogKeys(page)).toEqual([])
    await page.evaluate(() => window.__pptTest.shell.navigate('work'))
    await expect(page.locator('[data-page="work"]')).toHaveCount(1)
  }
  expect(pageErrors).toEqual([])
})

test('鎖上：三種按法都顯示已鎖上，留在工作畫面，由受保護入口重新驗證', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const lock = page.getByRole('button', { name: '已解鎖', exact: true })
  const locked = page.getByRole('button', { name: '已鎖上', exact: true })
  const initialIcon = await lock.locator('svg').innerHTML()
  await expect(lock).toHaveAccessibleName('已解鎖')
  await expect(lock).toHaveAttribute('title', '已解鎖')
  for (const how of PRESSES) {
    await press(page, lock, how)
    await expect(lock, how).toHaveCount(0)
    await expect(locked).toHaveCount(1)
    expect(await locked.locator('svg').innerHTML()).not.toBe(initialIcon)
    await locked.click()
    await expect(pinPrompt(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(locked).toBeFocused()
    expect(await dialogKeys(page)).toEqual([])
    await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
    await (await revealFunction(page, '村莊設定')).click()
    await expect(pinPrompt(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(pinPrompt(page)).toHaveCount(0)
    await expect(more(page), `${how} 關閉後的焦點`).toBeFocused()
    await (await revealFunction(page, '村莊設定')).click()
    await typeTestPin(page)
    await expect(page.getByRole('dialog', { name: '村莊設定' })).toBeVisible()
    await page.keyboard.press('Escape')
  }
  expect(pageErrors).toEqual([])
})

// 建置後的檔名是「名稱（@2x）-雜湊.png」，雜湊固定 8 個字元。
const parseFile = file => file.match(/^([a-z-]+?)(@2x)?-[\w-]{8}\.png$/)?.slice(1, 3) ?? [file, undefined]
const HEADER_ICONS = `${MAP_BUTTON} .ppt-icon, ${BUTTONS} .ppt-icon, ${MENU_BUTTONS} .ppt-icon`
const EXPECTED_FILES = ['map', 'tasks', 'shop', 'comments', 'student-checkin', 'back-to-list-wide',
  'history', 'wealth', 'tools', 'seating', 'squads', 'settings']
const IMAGE_SIZES = [[30, 24], ...Array(11).fill([30, 22])]

async function loadedIcons(page) {
  await revealWorkFunctions(page)
  const images = page.locator(HEADER_ICONS).locator('img')
  await expect(images).toHaveCount(12)
  const read = list => list.map(image => ({
    complete: image.complete && image.naturalWidth > 0,
    file: new URL(image.currentSrc || image.src).pathname.split('/').pop(),
    size: [image.getBoundingClientRect().width, image.getBoundingClientRect().height],
  }))
  await expect.poll(async () => (await images.evaluateAll(read)).every(item => item.complete)).toBe(true)
  return images.evaluateAll(read)
}

test('立體小圖（像素比 1）：地圖鈕與直列和下拉的功能鈕載 1 倍檔，顯示 30×24 與 30×22', async ({ page }) => {
  await openWorkPage(page)
  const loaded = await loadedIcons(page)
  expect(loaded.map(item => parseFile(item.file))).toEqual(EXPECTED_FILES.map(name => [name, undefined]))
  expect(loaded.map(item => item.size)).toEqual(IMAGE_SIZES)
})

test('立體小圖（像素比 2）：載 2 倍的檔，顯示尺寸不變', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ deviceScaleFactor: 2, baseURL })
  const page = await context.newPage()
  await openWorkPage(page)
  const loaded = await loadedIcons(page)
  expect(loaded.map(item => parseFile(item.file))).toEqual(EXPECTED_FILES.map(name => [name, '@2x']))
  expect(loaded.map(item => item.size)).toEqual(IMAGE_SIZES)
  await context.close()
})

test('立體小圖：圖片請求被攔下時格子寬高不變、沒有破圖、鈕上的字還在', async ({ page }) => {
  await page.route(/\.png(?:\?|$)/, route => route.abort())
  await openWorkPage(page)
  await revealWorkFunctions(page)
  await expect(page.locator(MAP_BUTTON).locator('.ppt-icon img')).toHaveCount(0)
  const cells = page.locator(HEADER_ICONS)
  await expect(cells).toHaveCount(12)
  await expect(cells.locator('img')).toHaveCount(0)
  const sizes = await cells.evaluateAll(list => list.map(cell => [cell.getBoundingClientRect().width, cell.getBoundingClientRect().height]))
  expect(sizes).toEqual(IMAGE_SIZES)
  await expect(page.locator(BUTTONS)).toHaveText(BUTTON_NAMES)
  await expect(page.locator(MENU_BUTTONS)).toHaveText(MENU_NAMES)
  await expect(page.locator(MAP_BUTTON)).toHaveAccessibleName('回到小鎮地圖')
  await expect(page.getByRole('button', { name: '已解鎖' })).toBeVisible()
  const brokenImages = await page.evaluate(() => [...document.images]
    .filter(image => image.complete && image.naturalWidth === 0 && image.getClientRects().length > 0).length)
  expect(brokenImages).toBe(0)
  for (const button of await page.locator(BUTTONS).all()) expect((await button.boundingBox()).height).toBe(40)
  expect((await page.locator(MAP_BUTTON).boundingBox()).height).toBe(40)
})

function recordRequests(page) {
  const urls = []
  page.on('request', request => urls.push(request.url()))
  return urls
}

const foreignRequests = (urls, origin) => urls.filter(url => !url.startsWith('data:') && !url.startsWith('blob:') && new URL(url).origin !== origin)
// 頭像圖是 webp（照 e2e/avatar.spec.js 的判斷：內嵌的 webp 資料或路徑以 .webp 結尾）。
// 地圖建築、底圖及裝飾帶是已知圖檔，其他 WebP 均納入頭像檢查。
const MAP_ARTWORK = /\/(?:(tasks|history|shop|wealth|tools|seating|squads|comments|settings|plaza)-[12]x-[\w-]+|(?:island-1024-2x|island-1180-2x|island-1440-2x|band-1x|band-2x)-[\w-]{8})\.webp$/
const isAvatarImage = url => url.startsWith('data:image/webp') || (!url.startsWith('data:') && new URL(url).pathname.endsWith('.webp') && !MAP_ARTWORK.test(new URL(url).pathname))
const avatarRequests = urls => urls.filter(isAvatarImage)

test('對外請求 0：開頁、進班、到工作畫面、逐一按頁首各鈕、開關視窗、切回地圖頁，請求全部是同一個來源，頭像圖只有村民卡用到的那幾張', async ({ page, baseURL }) => {
  const urls = recordRequests(page)
  const pageErrors = await openWorkPage(page, { path: './?demo=1' })
  const dialogs = page.locator('[role="dialog"]')
  const queue = async () => (await page.evaluate(() => window.__pptTest.connection.inspect())).queue
  for (let index = 0; index < 9; index++) {
    await (await revealFunction(page, FUNCTION_NAMES[index])).click()
    await expect(dialogs).toHaveCount(1)
    if (FUNCTION_CODES[index] === 'seating') {
      await expect(dialogs.locator('[data-seating-position="0_0"]')).toBeVisible()
    }
    await page.keyboard.press('Escape')
    await expect(dialogs).toHaveCount(0)
  }
  await page.getByRole('button', { name: '已解鎖', exact: true }).click()
  await (await revealFunction(page, '村莊設定')).click()
  await expect(pinPrompt(page)).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(pinPrompt(page)).toHaveCount(0)
  // 座位表關閉時會存檔。示範帳號不會送出這筆未修改的座位表，由治具清掉原筆。
  const pending = await queue()
  expect(pending).toEqual([expect.objectContaining({ type: 'seating.save', status: 'queued' })])
  await page.evaluate(id => window.__pptTest.connection.discardPending(id), pending[0].op_id)
  await expect.poll(queue).toEqual([])
  await expect(page.locator('.ppt-work-topbar [data-sync-kind]')).toHaveAccessibleName('已同步')
  await seedDeliveryIssue(page)
  await deliveryDetails(page).click()
  await expect(dialogs).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.locator(MAP_BUTTON).click()
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await page.getByRole('button', { name: '返回列表', exact: true }).click()
  await expect(page.locator('[data-page]')).toHaveCount(0)
  expect(urls.length).toBeGreaterThan(0)
  expect(foreignRequests(urls, new URL(baseURL).origin)).toEqual([])
  // 頭像圖只有村民卡用到的那幾張：全部同一來源、不內嵌，種類不超過畫面上村民卡（假資料班級 25 位村民）的頭像代號
  const cardAvatars = new Set((await import('../src/revamp/testing/demo/demo-class.js')).DEMO_ROWS
    .filter(row => row.entity === 'student').map(row => row.value.avatar.replace(/^v2:/, '')))
  for (const url of avatarRequests(urls)) {
    expect(url.startsWith(`${new URL(baseURL).origin}/assets/`), url).toBe(true)
    expect(cardAvatars.has(/\/assets\/([a-z_]+)-\d+-/.exec(url)?.[1]), url).toBe(true)
  }
  expect(pageErrors).toEqual([])
})

async function motionDurations(page, selector) {
  return page.locator(selector).evaluateAll(roots => {
    const seconds = value => value.split(',').map(part => parseFloat(part) || 0)
    const values = []
    for (const root of roots) {
      for (const element of [root, ...root.querySelectorAll('*')]) {
        const style = getComputedStyle(element)
        values.push(...seconds(style.animationDuration), ...seconds(style.transitionDuration))
      }
    }
    return values
  })
}

test('減少動態：開了減少動態時，頁首與工作畫面的轉場與滑過效果時間都是 0', async ({ page }) => {
  await openWorkPage(page)
  const scope = `${HEADER}, [data-page="work"]`
  // 對照組：平常頁首的鈕有滑過的轉場，避免下面的檢查空過。
  expect((await motionDurations(page, scope)).some(value => value > 0)).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator(BUTTONS).first().hover()
  await page.locator(MAP_BUTTON).hover()
  const durations = await motionDurations(page, scope)
  expect(durations.length).toBeGreaterThan(0)
  expect(durations.filter(value => value > 0)).toEqual([])
})

async function smallClickables(page, scope) {
  return page.locator(scope).locator('button, a[href], input, label, [tabindex]:not([tabindex="-1"])').evaluateAll(undersizedControls)
}

async function textBelow12(page, scope) {
  return page.locator(scope).evaluateAll(roots => {
    const small = []
    let checked = 0
    for (const root of roots) {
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
  test(`尺寸（寬度 ${width}）：頁首符合基準可點範圍（12/8 晚修訂），字不小於 12 像素；地圖鈕與十一顆鈕都看得到、按得到`, async ({ page }) => {
    await openWorkPage(page, { width })
    expect(await smallClickables(page, HEADER)).toEqual([])
    const controls = page.locator(BUTTONS).filter({ visible: true })
    await expect(controls).toHaveCount(width === 390 ? 0 : 5)
    if (width !== 390) await expect(controls).toHaveText(BUTTON_NAMES)
    await expect(page.getByRole('button', { name: '已解鎖' })).toBeVisible()
    await more(page).click()
    await expect(page.locator(MENU_BUTTONS)).toHaveText(width === 390 ? [...BUTTON_NAMES, ...MENU_NAMES] : MENU_NAMES)
    expect(await smallClickables(page, HEADER)).toEqual([])
    const text = await textBelow12(page, HEADER)
    expect(text.checked).toBeGreaterThan(12)
    expect(text.small).toEqual([])
    const targets = await page.locator(MENU_BUTTONS).all()
    for (const locator of [page.locator(MAP_BUTTON), more(page), ...await controls.all(), ...targets]) {
      await expect(locator).toBeVisible()
      await locator.click({ trial: true })
    }
  })
}
