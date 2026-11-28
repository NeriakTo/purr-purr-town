import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// 頭像元件：經只供測試的頭像總表（window.__pptTest.avatarSheet）驗證像素比、退路、請求與動態。
// 總表依名單順序排出 50 種，另有兩格「沒有頭像」（空值、認不得的代號）。
const catalog = JSON.parse(readFileSync(new URL('../src/revamp/avatar/avatar-catalog.json', import.meta.url), 'utf8'))
const KEYS = catalog.avatars.map(entry => entry.key)
const SIZE = 40
const EMPTY_ITEMS = ['none', 'unknown']

const READY = '.ppt-app[data-app-status="ready"]'
const DIALOG = '[role="dialog"]'
const SHEET = `${DIALOG} [data-avatar-sheet]`
const CELLS = `${SHEET} .ppt-avatar`

async function openEntry(page, path = './') {
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(path)
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.avatarSheet))
  return pageErrors
}

async function openSheet(page) {
  await page.evaluate(() => window.__pptTest.avatarSheet.open())
  await expect(page.locator(CELLS)).toHaveCount(KEYS.length + EMPTY_ITEMS.length)
}

// 每張圖都載完（或載不到）才往下量。
async function imagesSettled(page) {
  await page.waitForFunction(selector => [...document.querySelectorAll(selector)].every(img => img.complete), `${SHEET} img`)
}

function recordRequests(page) {
  const urls = []
  page.on('request', request => urls.push(request.url()))
  return urls
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// 地圖建築、底圖及裝飾帶是已知圖檔，其他 WebP 均納入頭像檢查。
const MAP_ARTWORK = /\/(?:(tasks|history|shop|wealth|tools|seating|squads|comments|settings|plaza)-[12]x-[\w-]+|(?:island-1024-2x|island-1180-2x|island-1440-2x|band-1x|band-2x)-[\w-]{8})\.webp$/
const isAvatarImage = url => url.startsWith('data:image/webp') || (!url.startsWith('data:') && new URL(url).pathname.endsWith('.webp') && !MAP_ARTWORK.test(new URL(url).pathname))
const avatarRequests = urls => urls.filter(isAvatarImage)

function foreignRequests(urls, origin) {
  return urls.filter(url => !url.startsWith('data:') && !url.startsWith('blob:') && new URL(url).origin !== origin)
}

// 視窗開啟的動畫跑完才量位置（動畫期間視窗會位移）。
async function readCells(page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)))
  return page.evaluate(selector => [...document.querySelectorAll(selector)].map(cell => {
    const box = element => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    }
    const img = cell.querySelector('img')
    return {
      item: cell.closest('[data-sheet-item]')?.dataset.sheetItem ?? null,
      key: cell.dataset.avatar ?? null,
      box: box(cell),
      background: getComputedStyle(cell).backgroundColor,
      text: cell.textContent,
      img: img && {
        src: img.currentSrc,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        box: box(img),
        alt: img.getAttribute('alt'),
      },
    }
  }), CELLS)
}

// 淺海色（--ppt-sea）換算成計算後的顏色字串。
function seaColor(page) {
  return page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.backgroundColor = 'var(--ppt-sea)'
    document.body.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  })
}

for (const ratio of [1, 2]) {
  test.describe(`像素比 ${ratio}`, () => {
    test.use({ deviceScaleFactor: ratio })

    test(`總表 50 種依名單順序，每張圖載 ${SIZE * ratio} 見方的獨立檔、顯示 40×40`, async ({ page, baseURL }) => {
      const origin = new URL(baseURL).origin
      const urls = recordRequests(page)
      const pageErrors = await openEntry(page)
      await openSheet(page)
      await imagesSettled(page)
      const cells = await readCells(page)
      const pictured = cells.slice(0, KEYS.length)

      expect(pictured.map(cell => cell.item)).toEqual(KEYS)
      for (const [index, cell] of pictured.entries()) {
        const key = KEYS[index]
        const file = new RegExp(`^${escapeRegExp(origin)}/assets/${key}-${SIZE * ratio}-[\\w-]+\\.webp$`)
        expect(cell.key, key).toBe(key)
        expect(cell.box, key).toMatchObject({ width: SIZE, height: SIZE })
        expect(cell.img, `${key} 沒有圖`).not.toBeNull()
        expect(cell.img.src, key).toMatch(file)
        expect(cell.img.naturalWidth, key).toBe(SIZE * ratio)
        expect(cell.img.naturalHeight, key).toBe(SIZE * ratio)
        expect(cell.img.box, key).toMatchObject({ width: SIZE, height: SIZE })
        expect(cell.img.alt, key).toBe('')
      }

      // 只載這個像素比要用的那一種檔，每種一個。
      const requested = avatarRequests(urls)
      expect(new Set(requested).size).toBe(KEYS.length)
      for (const url of requested) expect(url).toMatch(new RegExp(`^${escapeRegExp(origin)}/assets/[a-z_]+-${SIZE * ratio}-[\\w-]+\\.webp$`))
      expect(pageErrors).toEqual([])
    })
  })
}

test('兩格「沒有頭像」：40×40 的空格、淺海色底，沒有圖片、沒有字', async ({ page }) => {
  await openEntry(page)
  await openSheet(page)
  await imagesSettled(page)
  const sea = await seaColor(page)
  expect(sea).not.toBe('rgba(0, 0, 0, 0)')
  const cells = await readCells(page)

  const empty = cells.slice(KEYS.length)
  expect(empty.map(cell => cell.item)).toEqual(EMPTY_ITEMS)
  for (const cell of empty) {
    expect(cell.key, cell.item).toBeNull()
    expect(cell.box, cell.item).toMatchObject({ width: SIZE, height: SIZE })
    expect(cell.background, cell.item).toBe(sea)
    expect(cell.img, cell.item).toBeNull()
    expect(cell.text, cell.item).toBe('')
  }
  // 有圖的格子底色也是淺海色（和頭像圖裡畫好的淺藍底貼近）。
  for (const cell of cells.slice(0, KEYS.length)) expect(cell.background, cell.item).toBe(sea)
})

test('圖片請求被攔下：每格寬高與位置都和載得到時相同，沒有圖片元素、沒有破圖', async ({ page, context }) => {
  await openEntry(page)
  await openSheet(page)
  await imagesSettled(page)
  const loaded = await readCells(page)

  const blockedPage = await context.newPage()
  let aborted = 0
  await blockedPage.route('**/*.webp', route => {
    aborted += 1
    return route.abort()
  })
  const pageErrors = await openEntry(blockedPage)
  await openSheet(blockedPage)
  await expect(blockedPage.locator(`${SHEET} img`)).toHaveCount(0)
  expect(aborted).toBeGreaterThanOrEqual(KEYS.length)

  const blocked = await readCells(blockedPage)
  expect(blocked.map(cell => cell.item)).toEqual(loaded.map(cell => cell.item))
  expect(blocked.map(cell => cell.box)).toEqual(loaded.map(cell => cell.box))
  for (const cell of blocked) {
    expect(cell.box, cell.item).toMatchObject({ width: SIZE, height: SIZE })
    expect(cell.img, cell.item).toBeNull()
    expect(cell.text, cell.item).toBe('')
  }
  expect(pageErrors).toEqual([])
})

test('帶 ?demo=1 開頁、進班：停在地圖頁時沒有頭像圖的請求；切到工作畫面後只有村民卡用到的那幾種、同一種像素比的檔、不內嵌', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin
  const urls = recordRequests(page)
  const pageErrors = await openEntry(page, './?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await expect(page.locator('[data-page="map"]')).toHaveCount(1)
  // 第一段：進班後停在地圖頁，頭像請求是 0（頭像模組沒有預先抓圖）
  expect(urls.length).toBeGreaterThan(0)
  expect(avatarRequests(urls)).toEqual([])

  // 第二段：切到工作畫面，等村民卡的頭像都載完，請求的種類恰好是畫面上村民卡用到的頭像代號，都是 1 倍的獨立檔
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  const cardImages = page.locator('.ppt-plaza-card .ppt-avatar img')
  await expect(cardImages.first()).toBeVisible()
  await page.waitForFunction(() => [...document.querySelectorAll('.ppt-plaza-card .ppt-avatar img')].every(img => img.complete))
  const used = await page.locator('.ppt-plaza-card .ppt-avatar[data-avatar]').evaluateAll(cells => [...new Set(cells.map(cell => cell.dataset.avatar))].sort())
  const requested = avatarRequests(urls)
  expect(used.length).toBeGreaterThan(0)
  for (const url of requested) expect(url).toMatch(new RegExp(`^${escapeRegExp(origin)}/assets/[a-z_]+-${SIZE}-[\\w-]+\\.webp$`))
  expect([...new Set(requested.map(url => /\/assets\/([a-z_]+)-\d+-/.exec(url)[1]))].sort()).toEqual(used)
  expect(pageErrors).toEqual([])
})

test('打開總表到關閉：請求全部是同一個來源，頭像圖不是內嵌的資料', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin
  const urls = recordRequests(page)
  await openEntry(page)
  await openSheet(page)
  await imagesSettled(page)
  await page.keyboard.press('Escape')
  await expect(page.locator(DIALOG)).toHaveCount(0)

  expect(foreignRequests(urls, origin)).toEqual([])
  const requested = avatarRequests(urls)
  // 對照組：總表確實發出了頭像圖的請求，上一項「請求是 0」的判斷不會空過。
  expect(new Set(requested).size).toBe(KEYS.length)
  for (const url of requested) expect(url.startsWith(`${origin}/assets/`), url).toBe(true)
})

test('頭像格與圖沒有動畫與轉場', async ({ page }) => {
  await openEntry(page)
  await openSheet(page)
  await imagesSettled(page)
  const motion = await page.evaluate(selector => {
    const seconds = value => value.split(',').map(part => parseFloat(part) || 0)
    return [...document.querySelectorAll(selector)]
      .flatMap(cell => [cell, ...cell.querySelectorAll('*')])
      .map(element => {
        const style = getComputedStyle(element)
        return { animation: style.animationName, durations: [...seconds(style.animationDuration), ...seconds(style.transitionDuration)] }
      })
  }, CELLS)
  expect(motion.length).toBeGreaterThan(KEYS.length)
  for (const { animation, durations } of motion) {
    expect(animation).toBe('none')
    expect(durations.filter(value => value > 0)).toEqual([])
  }
})
