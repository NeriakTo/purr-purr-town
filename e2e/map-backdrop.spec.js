import { readFile, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const BACKDROP = '.ppt-map-backdrop'
const BAND = '.ppt-map-band-image'
const WHEN = new Date('2026-11-15T09:00:00+08:00')
const islandUrl = width => new RegExp('/island-' + width + '-2x-[\\w-]+\\.webp$')

test.use({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })

async function enter(page, liveIsland = false) {
  await page.clock.setFixedTime(WHEN)
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(liveIsland => {
    if (liveIsland) window.__pptTest.mapPage.selectLiveIsland()
    return window.__pptTest.demoClass.enter()
  }, liveIsland)
  await expect(page.locator('.ppt-map-page')).toBeVisible()
}

async function shellWidth(page, width) {
  await page.locator('.ppt-shell').evaluate((shell, width) => { shell.style.width = width + 'px' }, width)
}

async function decoded(locator, url) {
  await expect(locator).toBeVisible()
  await expect(locator).toHaveAttribute('src', url)
  expect(await locator.evaluate(async image => {
    await image.decode()
    return image.naturalWidth
  })).toBeGreaterThan(0)
}

test('靜態圖依容器級距切換，縮窄只顯示有解碼的裝飾帶', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 975 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enter(page)
  for (const [width, tier] of [[1440, 1440], [1439, 1180], [1180, 1180], [1179, 1024], [1024, 1024]]) {
    await shellWidth(page, width)
    await decoded(page.locator(BACKDROP), islandUrl(tier))
    await expect(page.locator(BAND)).toHaveCount(0)
  }
  await shellWidth(page, 1023)
  await decoded(page.locator(BAND), /\/band-1x-[\w-]+\.webp$/)
  await expect(page.locator(BACKDROP)).toHaveCount(0)
  await expect(page.locator('.ppt-map-deco')).toHaveCSS('height', '96px')
})

test('隱藏的島上焦點改放同功能列或頁首，回寬保留焦點', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enter(page)
  const building = page.locator('.ppt-map-building[data-ppt-function="shop"]')
  const row = page.locator('.ppt-map-list').getByRole('button', { name: '橘喵商店' })
  await building.focus()
  await shellWidth(page, 1023)
  await expect(row).toBeFocused()
  await page.screenshot({ path: info.outputPath('縮窄-同名清單列焦點.png') })
  await shellWidth(page, 1024)
  await expect(row).toBeFocused()
  await page.locator('.ppt-map-plaza').focus()
  await shellWidth(page, 1023)
  await expect(page.locator('.ppt-map-topbar').getByRole('button', { name: '進入小鎮' })).toBeFocused()
  await page.screenshot({ path: info.outputPath('縮窄-頁首入口焦點.png') })
})

const AREA = '.ppt-map-area'
const CANVAS = AREA + ' > canvas'
const SHADOWS = AREA + ' .ppt-town-shadow:visible'
const ART = /\/(tasks|history|shop|wealth|tools|seating|squads|comments|settings|plaza)-[12]x-[\w-]+\.webp$/
const DECORATION = /\/(island-(1024|1180|1440)-2x|band-[12]x)-[\w-]+\.webp$/
const SCENE = /\/island-scene-[\w-]+\.js$/

for (const density of [1, 2]) {
  test.describe('上站圖檔密度 ' + density, () => {
    test.use({ deviceScaleFactor: density })
    test('核准圖檔在實際寬窄路徑可解碼且尺寸正確', async ({ page }) => {
      const manifest = JSON.parse(await readFile(new URL('../src/revamp/map/backdrop/manifest.json', import.meta.url), 'utf8'))
      await enter(page)
      for (const width of [1024, 1180, 1440]) {
        await shellWidth(page, width)
        const image = page.locator(BACKDROP)
        await decoded(image, islandUrl(width))
        const asset = manifest.assets.find(asset => asset.containerWidth === width)
        expect(await image.evaluate(node => [node.naturalWidth, node.naturalHeight])).toEqual([asset.width, asset.height])
      }
      for (const asset of manifest.artwork.filter(asset => asset.density === density)) {
        const prefix = asset.file.replace('.webp', '-')
        const image = page.locator(AREA + ` img[src*="/${prefix}"]`)
        await expect(image).toBeVisible()
        expect(await image.evaluate(async node => {
          await node.decode()
          return [node.naturalWidth, node.naturalHeight, node.alt, node.getAttribute('aria-hidden'), node.tabIndex]
        })).toEqual([asset.width, asset.height, '', 'true', -1])
      }
      await shellWidth(page, 1023)
      const band = page.locator(BAND)
      await decoded(band, new RegExp(`/band-${density}x-[\\w-]+\\.webp$`))
      const asset = manifest.assets.find(asset => asset.kind === 'band' && asset.density === density)
      expect(await band.evaluate(node => [node.naturalWidth, node.naturalHeight])).toEqual([asset.width, asset.height])
    })
  })
}

async function probe(page, kind, loseOnCreate = false) {
  await page.addInitScript(({ kind, loseOnCreate }) => {
    window.mapProbe = { contexts: 0, realContexts: 0, rendererFailures: 0, frames: [], measurements: [] }
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type !== 'webgl2') return getContext.call(this, type, ...args)
      window.mapProbe.contexts++
      if (kind === 'webgl') return null
      const gl = getContext.call(this, type, ...args)
      if (!gl) return gl
      window.mapProbe.realContexts++
      if (loseOnCreate) queueMicrotask(() => gl.getExtension('WEBGL_lose_context')?.loseContext())
      if (kind === 'renderer') {
        gl.getContextAttributes = () => {
          window.mapProbe.rendererFailures++
          throw new Error('受控的繪圖器建立失敗')
        }
      }
      return gl
    }
    document.addEventListener('ppt:island-frame', event => window.mapProbe.frames.push(event.detail))
    document.addEventListener('ppt:island-wave-measurement', event => window.mapProbe.measurements.push(event.detail))
  }, { kind, loseOnCreate })
}

async function evidence(info, name, value) {
  const path = info.outputPath(name + '.json')
  await writeFile(path, JSON.stringify(value, null, 2))
  await info.attach(name, { path, contentType: 'application/json' })
}

async function observeFrames(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function screen(page) {
  const root = page.locator('.ppt-map-page')
  return {
    ax: await root.ariaSnapshot(),
    dom: await root.evaluate(root => ({
      visible: root.innerText,
      names: Array.from(root.querySelectorAll('[title], [alt]:not([alt=""]), [aria-label], [aria-live], [role="alert"]'),
        node => [node.tagName, ...['title', 'alt', 'aria-label', 'aria-live', 'role'].map(key => node.getAttribute(key))]),
    })),
  }
}

for (const pending of [0, 1]) {
  test('預設插畫離線跨寬、重進班及直入工作維持完整佇列 ' + pending, async ({ page, baseURL }, info) => {
    const requests = []
    page.on('request', request => requests.push(request.url()))
    const decorationRequests = () => requests.filter(url => ART.test(url) || DECORATION.test(url))
    await page.clock.setFixedTime(WHEN)
    await page.goto('./')
    await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
    await expect(page.locator('.ppt-app')).toHaveAttribute('data-app-status', 'ready')
    expect(decorationRequests()).toEqual([])
    await page.evaluate(() => window.__pptTest.demoClass.enter())
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    if (pending) await page.evaluate(() => window.__pptTest.demoClass.createPending(1))
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: true }))
    const snapshot = () => page.evaluate(() => window.__pptTest.shell.snapshot())
    const initial = await snapshot()
    expect(initial.records).toHaveLength(pending)
    expect(initial.summary.q).toBe(pending)
    const states = []
    await page.locator(AREA + ' button').first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await shellWidth(page, 1023)
    await decoded(page.locator(BAND), /\/band-1x-[\w-]+\.webp$/)
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    states.push(await snapshot())
    await shellWidth(page, 1180)
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    await page.locator('.ppt-map-entry input').check()
    await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('work')
    const beforeWork = decorationRequests()
    await page.evaluate(() => window.__pptTest.mapPage.reenter())
    await expect(page.locator('[data-page=work]')).toBeVisible()
    states.push(await snapshot())
    expect(decorationRequests()).toEqual(beforeWork)
    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    states.push(await snapshot())
    expect(states).toEqual(Array(states.length).fill(initial))
    expect(requests.filter(url => new URL(url).origin !== new URL(baseURL).origin || SCENE.test(url))).toEqual([])
    await evidence(info, '預設插畫完整佇列與網路', { initial, states, requests })
  })
}

for (const kind of ['normal', 'motion', 'webgl', 'renderer', 'lost']) {
  test('預設插畫不啟動 3D ' + kind, async ({ page }, info) => {
    if (kind === 'motion') await page.emulateMedia({ reducedMotion: 'reduce' })
    await probe(page, kind, kind === 'lost')
    const requests = []
    page.on('request', request => requests.push(request.url()))
    await enter(page)
    await observeFrames(page)
    await expect(page.locator(CANVAS)).toHaveCount(0, { timeout: 2000 })
    const state = await page.evaluate(() => window.mapProbe)
    expect(state.contexts).toBe(0)
    expect(requests.filter(url => SCENE.test(url))).toEqual([])
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    await expect(page.locator(AREA + ' img')).toHaveCount(11)
    await evidence(info, '預設插畫', { requests, state })
  })
}

test('改第一棟按鈕高度不影響容器選圖級距', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enter(page)
  await decoded(page.locator(BACKDROP), islandUrl(1180))
  const building = page.locator(AREA + ' .ppt-map-building').first()
  const artwork = building.locator('img')
  await expect(artwork).toBeVisible()
  const width = await artwork.evaluate(image => image.getBoundingClientRect().width)
  await building.evaluate(button => { button.style.height = '76px' })
  await page.setViewportSize({ width: 1180, height: 830 })
  await observeFrames(page)
  await expect(page.locator(BACKDROP)).toHaveAttribute('src', islandUrl(1180))
  await expect(artwork).toBeVisible()
  expect(await artwork.evaluate(image => image.getBoundingClientRect().width)).toBe(width)
})

for (const kind of ['motion', 'webgl', 'renderer', 'lost']) {
  test('寬版靜態退路 ' + kind, async ({ page, baseURL }, info) => {
    if (kind === 'motion') await page.emulateMedia({ reducedMotion: 'reduce' })
    await probe(page, kind)
    const requests = []
    const errors = []
    page.on('request', req => requests.push(req.url()))
    page.on('pageerror', error => errors.push(error.message))
    await enter(page, true)

    if (kind === 'lost') {
      await expect(page.locator(CANVAS)).toHaveCount(1)
      await expect(page.locator(AREA + ' img')).toHaveCount(10)
      await page.locator(CANVAS).evaluate(canvas => canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
    }

    await expect(page.locator(CANVAS)).toHaveCount(0)
    const image = page.locator(BACKDROP)
    await decoded(image, islandUrl(1180))
    await expect(page.locator(SHADOWS)).toHaveCount(18)
    await expect(page.locator(AREA + ' img')).toHaveCount(11)
    await expect(image).toHaveAttribute('alt', '')
    await expect(image).toHaveAttribute('aria-hidden', 'true')
    await expect(image).toHaveCSS('pointer-events', 'none')
    await expect(image).not.toHaveAttribute('title')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('img')).toHaveCount(0)
    const original = await page.evaluate(() => window.mapProbe)
    const size = await image.evaluate(node => [node.naturalWidth, node.naturalHeight, devicePixelRatio])
    expect(size.slice(0, 2)).toEqual([1688, 1115])
    const counts = { motion: [0, 0, 0], webgl: [1, 0, 0], renderer: [1, 1, 1], lost: [2, 2, 0] }
    expect([original.contexts, original.realContexts, original.rendererFailures]).toEqual(counts[kind])
    expect(original.frames.length).toBe(kind === 'lost' ? 1 : 0)
    expect(requests.filter(url => SCENE.test(url))).toHaveLength(Number(kind !== 'motion'))
    expect(requests.filter(url => DECORATION.test(url))).toHaveLength(1)
    expect(requests.filter(url => new URL(url).origin !== new URL(baseURL).origin)).toEqual([])
    expect(errors).toEqual([])
    await page.screenshot({ path: info.outputPath('1180-' + kind + '.png') })
    await evidence(info, '路徑與快照', { original, requests, size, screen: await screen(page) })

    if (kind === 'lost') {
      await shellWidth(page, 1160)
      await decoded(image, islandUrl(1024))
      await page.keyboard.press('Tab')
      await observeFrames(page)
      await page.waitForTimeout(1100)
      expect(await page.evaluate(() => window.mapProbe)).toEqual(original)
      await expect(page.locator(CANVAS)).toHaveCount(0)
    }
  })
}

test('即時首幀前仍只有十張建築圖', async ({ page }, info) => {
  let release
  const held = new Promise(resolve => { release = resolve })
  let requested = false
  const requests = []
  page.on('request', req => requests.push(req.url()))
  await page.route(SCENE, async route => {
    requested = true
    await held
    await route.continue()
  })
  try {
    await enter(page, true)
    await expect.poll(() => requested).toBe(true)
    await expect(page.locator(AREA + ' img')).toHaveCount(10)
    await expect(page.locator(CANVAS)).toHaveCount(0)
    expect(requests.filter(url => DECORATION.test(url))).toEqual([])
  } finally {
    release()
  }
  await expect(page.locator(CANVAS)).toHaveCount(1)
  await expect(page.locator(AREA + ' img')).toHaveCount(10)
  await evidence(info, '請求', requests)
})

for (const invalid of [404, 200]) {
  test('寬版圖 ' + invalid + ' 時海色承接，零影且保留十個入口', async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.route(islandUrl(1180), route => route.fulfill({ status: invalid, contentType: 'image/webp', body: 'bad image' }))
    const failed = page.waitForResponse(islandUrl(1180))
    await enter(page)
    expect((await failed).status()).toBe(invalid)
    await expect(page.locator(AREA + ' button img')).toHaveCount(10)
    await page.locator(AREA + ' button img').evaluateAll(images => Promise.all(images.map(image => image.decode())))
    await observeFrames(page)
    await expect(page.locator(BACKDROP)).toHaveCount(0)
    await expect(page.locator(SHADOWS)).toHaveCount(0)
    await expect(page.locator(AREA)).toHaveCSS('background-color', 'rgb(142, 198, 222)')
    await expect(page.locator(AREA + ' button')).toHaveCount(10)
    await expect(page.locator('.ppt-map-list button')).toHaveCount(9)
    await page.screenshot({ path: info.outputPath('1180-底圖失敗-' + invalid + '.png') })
    await evidence(info, '失圖快照', await screen(page))
  })
}

for (const all of [false, true]) {
  test('建築圖失敗，入口及名牌幾何保持 ' + (all ? '全部' : '單棟'), async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await enter(page)
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    const geometry = () => page.locator(AREA + ' button, ' + AREA + ' button > span:not([aria-hidden])').evaluateAll(
      nodes => nodes.map(node => [node.innerText, node.getBoundingClientRect().toJSON()]),
    )
    const expected = await geometry()
    const text = await screen(page)
    await page.route(all ? DECORATION : /\/shop-[12]x-[\w-]+\.webp$/, route => route.abort())
    if (all) await page.route(ART, route => route.abort())
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
    await page.evaluate(() => window.__pptTest.demoClass.enter())
    await expect(page.locator(AREA + ' button img')).toHaveCount(all ? 0 : 9)
    await expect(page.locator(SHADOWS)).toHaveCount(all ? 0 : 16)
    if (all) await expect(page.locator(AREA)).toHaveCSS('background-color', 'rgb(142, 198, 222)')
    const actual = await geometry()
    expect(actual).toEqual(expected)
    expect(await screen(page)).toEqual(text)
    await evidence(info, '入口幾何與文字', { expected, actual, text, dpr: 1, width: 1180 })
    await page.screenshot({ path: info.outputPath(all ? '1180-全失圖.png' : '1180-商店失圖.png') })
  })
}

test('跨級距，舊圖晚解碼或晚失敗不能蓋掉當前圖和影', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 975 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const releases = new Map()
  for (const tier of [1440, 1024]) {
    await page.route(islandUrl(tier), async route => {
      await new Promise(resolve => { releases.set(tier, resolve) })
      if (tier === 1440) await route.continue()
      else await route.fulfill({ status: 200, body: 'bad image', contentType: 'image/webp' })
    })
  }
  try {
    await enter(page)
    await expect.poll(() => releases.has(1440)).toBe(true)
    await expect(page.locator(BACKDROP)).toHaveCount(0)
    await expect(page.locator(SHADOWS)).toHaveCount(0)
    await shellWidth(page, 1024)
    await expect.poll(() => releases.has(1024)).toBe(true)
    await shellWidth(page, 1180)
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    const responses = [page.waitForResponse(islandUrl(1440)), page.waitForResponse(islandUrl(1024))]
    for (const release of releases.values()) release()
    await Promise.all(responses)
    await observeFrames(page)
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    await expect(page.locator(SHADOWS)).toHaveCount(18)
    await evidence(info, '最終靜態圖', await page.locator(BACKDROP).getAttribute('src'))
  } finally {
    for (const release of releases.values()) release()
  }
})

test('資產切級依 HTTP 實際傳輸計數，窄版只取裝飾帶', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1440, height: 975 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(() => {
    const style = document.createElement('style')
    style.textContent = '.ppt-shell { width: 1023px }'
    document.addEventListener('DOMContentLoaded', () => document.head.append(style))
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  const network = new Map()
  cdp.on('Network.requestWillBeSent', event => {
    if (DECORATION.test(event.request.url) || ART.test(event.request.url)) {
      network.set(event.requestId, { url: event.request.url, bytes: 0 })
    }
  })
  cdp.on('Network.requestServedFromCache', event => {
    const entry = network.get(event.requestId)
    if (entry) entry.cache = true
  })
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    const entry = network.get(requestId)
    if (entry) Object.assign(entry, { status: response.status, disk: response.fromDiskCache })
  })
  cdp.on('Network.loadingFinished', event => {
    const entry = network.get(event.requestId)
    if (entry) entry.bytes = event.encodedDataLength
  })

  await enter(page)
  await decoded(page.locator(BAND), /\/band-1x-[\w-]+\.webp$/)
  expect(Array.from(network.values()).map(entry => entry.url)).toEqual([await page.locator(BAND).evaluate(node => node.src)])
  for (const width of [1024, 1023, 1024, 1179, 1180, 1179, 1439, 1440, 1439, 1440, 1023]) {
    await shellWidth(page, width)
    if (width < 1024) await decoded(page.locator(BAND), /\/band-1x-[\w-]+\.webp$/)
    else await decoded(page.locator(BACKDROP), islandUrl(width < 1180 ? 1024 : width < 1440 ? 1180 : 1440))
  }
  await observeFrames(page)
  const records = Array.from(network.values()).filter(entry => DECORATION.test(entry.url))
  const bodies = records.filter(entry => !entry.cache && !entry.disk && entry.status === 200 && entry.bytes > 0)
  expect(bodies).toHaveLength(4)
  expect(new Set(bodies.map(item => item.url)).size).toBe(4)
  await evidence(info, 'CDP 請求與傳輸', Array.from(network.values()))
})

test('視窗開著跨 1024 仍由視窗持有焦點，關閉後由原後備接手', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enter(page)
  await page.locator(AREA + ' .ppt-map-building').first().click()
  const close = page.getByRole('dialog').getByRole('button', { name: '關閉' })
  await close.focus()
  await shellWidth(page, 1023)
  await expect(page.locator(AREA)).toBeHidden()
  await expect(close).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('section.ppt-page[data-page="map"]')).toBeFocused()
  await shellWidth(page, 1180)
  await expect(page.locator('section.ppt-page[data-page="map"]')).toBeFocused()
})

test('裝飾帶失圖回到等高海色，清單仍可操作', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 888 })
  await probe(page)
  await page.route(/\/band-1x-[\w-]+\.webp$/, route => route.abort())
  const failed = page.waitForEvent('requestfailed', request => DECORATION.test(request.url()))
  await enter(page)
  await failed
  await observeFrames(page)
  const band = page.locator('.ppt-map-deco')
  await expect(band.locator('*')).toHaveCount(0)
  await expect(band).toHaveCSS('height', '96px')
  await expect(band).toHaveCSS('background-color', 'rgb(142, 198, 222)')
  await page.locator('.ppt-map-list__row').first().focus()
  await page.keyboard.press('Space')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.ppt-map-list__row').first()).toBeFocused()
  expect(await page.evaluate(() => window.mapProbe.contexts)).toBe(0)
  await page.screenshot({ path: info.outputPath('390-裝飾帶失圖.png') })
})

for (const dpr of [1, 1.49, 1.5, 2]) {
  test.describe('裝飾帶 DPR ' + dpr, () => {
    test.use({ deviceScaleFactor: dpr })
    test('四個窄寬置中裁切，只有一張圖而且不攔點', async ({ page }, info) => {
      await page.setViewportSize({ width: 390, height: 888 })
      await probe(page)
      const requests = []
      page.on('request', request => requests.push(request.url()))
      await enter(page)
      const results = []
      for (const width of [390, 820, 1000, 1023]) {
        await page.setViewportSize({ width, height: 888 })
        const band = page.locator(BAND)
        await decoded(band, dpr >= 1.5 ? /\/band-2x-[\w-]+\.webp$/ : /\/band-1x-[\w-]+\.webp$/)
        const result = await band.evaluate(image => {
          const band = image.parentElement
          const box = band.getBoundingClientRect()
          const style = getComputedStyle(image)
          const point = [box.x + box.width / 2, box.y + box.height / 2]
          return {
            width: innerWidth, dpr: devicePixelRatio, height: box.height, fileWidth: image.naturalWidth,
            fit: style.objectFit, position: style.objectPosition, pointer: style.pointerEvents,
            alt: image.getAttribute('alt'), title: image.getAttribute('title'), aria: image.getAttribute('aria-hidden'),
            tab: image.tabIndex, hit: document.elementFromPoint(...point) === image,
            horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          }
        })
        expect(result).toMatchObject({
          width, height: 96, fileWidth: dpr >= 1.5 ? 2048 : 1024,
          fit: 'cover', position: '50% 50%', pointer: 'none', alt: '', title: null, aria: 'true', tab: -1, hit: false, horizontal: 0,
        })
        await expect(page.locator(CANVAS)).toHaveCount(0)
        await expect(page.locator('.ppt-map-list button')).toHaveCount(9)
        results.push(result)
        if (width === 390) await page.screenshot({ path: info.outputPath('390-裝飾帶-' + dpr + '.png') })
      }
      expect(requests.filter(url => SCENE.test(url) || ART.test(url))).toEqual([])
      expect(requests.filter(url => DECORATION.test(url))).toHaveLength(1)
      expect(await page.evaluate(() => window.mapProbe.contexts)).toBe(0)
      await evidence(info, '窄版裁切與請求', { results, requests })
    })
  })
}

for (const kind of ['webgl', 'renderer', 'lost']) {
  test('跨窄後再回寬可重新嘗試 ' + kind, async ({ page }) => {
    await page.addInitScript(kind => {
      window.failIsland = true
      window.contextAttempts = 0
      const getContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type !== 'webgl2') return getContext.call(this, type, ...args)
        window.contextAttempts++
        if (window.failIsland && kind === 'webgl') return null
        const gl = getContext.call(this, type, ...args)
        if (window.failIsland && kind === 'renderer' && gl) gl.getContextAttributes = () => { throw new Error('繪圖器建立失敗') }
        return gl
      }
    }, kind)
    await enter(page, true)
    const canvas = page.locator(CANVAS)
    const back = page.locator(BACKDROP)
    const lose = async () => {
      await expect(canvas).toHaveCount(1)
      await canvas.evaluate(node => node.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
    }
    await expect(page.locator(BAND)).toHaveCount(0)
    if (kind === 'lost') await lose()
    await decoded(back, islandUrl(1180))
    const before = await page.evaluate(() => window.contextAttempts)
    await page.setViewportSize({ width: 820, height: 820 })
    await expect(page.locator(BAND)).toBeVisible()
    await expect(back).toHaveCount(0)
    await expect(canvas).toHaveCount(0)
    await page.setViewportSize({ width: 1180, height: 820 })
    if (kind === 'lost') await lose()
    await decoded(back, islandUrl(1180))
    expect(await page.evaluate(() => window.contextAttempts)).toBe(before * 2)
    await page.setViewportSize({ width: 820, height: 820 })
    await expect(page.locator(BAND)).toBeVisible()
    await page.evaluate(() => { window.failIsland = false })
    await page.setViewportSize({ width: 1180, height: 820 })
    await expect(canvas).toHaveCount(1)
    await expect(back).toHaveCount(0)
    expect(await page.evaluate(() => window.contextAttempts)).toBe(before * 2 + 1)
  })
}

for (const pending of [0, 1]) {
  test('跨即時、退路、窄版和視窗維持完整佇列 ' + pending, async ({ page, baseURL }, info) => {
    const requests = []
    page.on('request', request => requests.push(request.url()))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await enter(page, true)
    const snapshot = () => page.evaluate(() => window.__pptTest.shell.snapshot())
    if (pending) await page.evaluate(() => window.__pptTest.demoClass.createPending(1))
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: true }))
    await expect(page.locator('[data-banner=offline]')).toContainText(`待送 ${pending ? 1 : 0} 筆`)
    await expect(page.locator('[data-sync-kind]')).toHaveCount(1)
    await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('離線')
    await decoded(page.locator(BACKDROP), islandUrl(1180))
    const initial = await snapshot()
    expect(initial.records).toHaveLength(pending)
    expect(initial.summary.q).toBe(pending)
    const states = []
    const text = await screen(page)
    await page.screenshot({ path: info.outputPath('1180-離線退路.png') })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(page.locator(CANVAS)).toHaveCount(1)
    expect(await screen(page)).toEqual(text)
    states.push(await snapshot())

    await page.locator(AREA + ' button').first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.screenshot({ path: info.outputPath('1180-共用視窗.png') })
    await page.keyboard.press('Escape')
    states.push(await snapshot())
    await page.locator('.ppt-map-plaza').click()
    await expect(page.locator('[data-page=work]')).toBeVisible()
    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    await expect(page.locator(CANVAS)).toHaveCount(1)
    states.push(await snapshot())

    await page.setViewportSize({ width: 390, height: 888 })
    await expect(page.locator(BAND)).toBeVisible()
    await expect(page.locator(CANVAS)).toHaveCount(0)
    states.push(await snapshot())
    await page.setViewportSize({ width: 1180, height: 820 })
    await expect(page.locator(CANVAS)).toHaveCount(1)
    await page.locator('.ppt-map-entry input').check()
    await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('work')
    states.push(await snapshot())
    await page.screenshot({ path: info.outputPath('1180-進班開關.png') })
    expect(states).toEqual(Array(states.length).fill(initial))
    expect(requests.filter(url => new URL(url).origin !== new URL(baseURL).origin)).toEqual([])
    await evidence(info, '完整佇列、同步摘要、可及快照與網路', { initial, states, text, requests })
  })
}

async function pixels(page, picture, points) {
  return page.evaluate(async ({ source, points }) => {
    const image = new Image()
    image.src = source
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return points.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data))
  }, { source: 'data:image/png;base64,' + picture.toString('base64'), points })
}

test('有效靜態圖上的真淡影與受控綠底相乘', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enter(page)
  const image = page.locator(BACKDROP)
  await decoded(image, islandUrl(1180))
  await expect(page.locator(SHADOWS)).toHaveCount(18)
  const point = [151, 297]
  const realShade = await page.screenshot({ path: info.outputPath('1180-靜態真淡影.png') })
  const hide = await page.addStyleTag({ content: '.ppt-town-shadow { visibility: hidden }' })
  const realGround = await page.screenshot({ path: info.outputPath('1180-靜態原色.png') })
  const [shaded] = await pixels(page, realShade, [point])
  const [ground] = await pixels(page, realGround, [point])
  expect(ground[1]).toBeGreaterThan(Math.max(ground[0], ground[2]))
  expect(shaded[1]).toBeGreaterThan(Math.max(shaded[0], shaded[2]))
  expect(shaded[1]).toBeLessThan(ground[1])

  await image.evaluate(async node => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')
    context.fillStyle = 'rgb(80,195,110)'
    context.fillRect(0, 0, 1, 1)
    node.src = canvas.toDataURL()
    await node.decode()
  })

  const cast = page.locator(AREA + ' .ppt-map-building[data-ppt-function="tasks"] .ppt-town-shadow--cast')
  await cast.evaluate((cast, [x, y]) => {
    const parent = cast.offsetParent.getBoundingClientRect()
    Object.assign(cast.style, {
      visibility: 'visible', left: x - parent.x - 4 + 'px', top: y - parent.y - 4 + 'px', margin: '0',
      width: '9px', height: '9px', transform: 'none', borderRadius: '0', filter: 'none',
    })
  }, point)
  const controlled = await page.screenshot({ path: info.outputPath('1180-靜態受控淡影.png') })
  const [sample] = await pixels(page, controlled, [point])
  const expected = [80, 195, 110].map((value, i) => value * [203, 207, 214][i] / 255)
  for (const [i, value] of expected.entries()) expect(Math.abs(sample[i] - value)).toBeLessThanOrEqual(3)
  await hide.evaluate(node => node.remove())
  await evidence(info, '真草地和受控色', { point, ground, shaded, sample, expected })
})

test('靜態圖透過所有入口與名牌的中心命中', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await enter(page)
  await decoded(page.locator(BACKDROP), islandUrl(1180))
  const hits = await page.locator(AREA + ' button').evaluateAll(buttons => buttons.map(button =>
    [button, button.querySelector('.ppt-map-nameplate, .ppt-map-plaza__name')].map(node => {
      const box = node.getBoundingClientRect()
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      const hit = document.elementFromPoint(x, y)?.closest('button') === button
      return { name: button.innerText, x, y, hit, width: box.width, height: box.height, font: getComputedStyle(node).fontSize }
    }),
  ))
  await evidence(info, '命中、尺寸和語意字級', hits)
  for (const [button, label] of hits) {
    expect(button.hit && label.hit).toBe(true)
    expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(44)
    expect(parseFloat(label.font)).toBeGreaterThanOrEqual(12)
  }
})

test('舊圖解碼成功不能提前揭開尚未解碼的新圖', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const releases = new Map()
  for (const tier of [1180, 1024]) {
    await page.route(islandUrl(tier), async route => {
      await new Promise(resolve => { releases.set(tier, resolve) })
      await route.continue()
    })
  }
  try {
    await enter(page)
    await expect.poll(() => releases.has(1180)).toBe(true)
    await shellWidth(page, 1024)
    await expect.poll(() => releases.has(1024)).toBe(true)
    const response = page.waitForResponse(islandUrl(1180))
    releases.get(1180)()
    await (await response).finished()
    await observeFrames(page)
    await expect(page.locator(BACKDROP)).toHaveCount(0)
    await expect(page.locator(SHADOWS)).toHaveCount(0)
    releases.get(1024)()
    await decoded(page.locator(BACKDROP), islandUrl(1024))
  } finally {
    for (const release of releases.values()) release()
  }
})
