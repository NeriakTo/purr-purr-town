import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const AREA = '.ppt-map-area'
const ISLAND = `${AREA} > canvas`
const WHEN = new Date('2026-11-15T09:00:00+08:00')
const SCENE_CHUNK = /island-scene-[\w-]+\.js$/

test.use({ timezoneId: 'Asia/Taipei' })

async function record(info, name, data) {
  const path = info.outputPath(name + '.json')
  await writeFile(path, JSON.stringify(data, null, 2))
  await info.attach(name, { path, contentType: 'application/json' })
}

async function capture(page) {
  await page.addInitScript(() => {
    window.islandProbe = { attempts: 0, frames: [] }
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type === 'webgl2') window.islandProbe.attempts++
      return getContext.call(this, type, ...args)
    }
    document.addEventListener('ppt:island-frame', event => {
      window.islandProbe.frames.push({ ...event.detail, at: performance.now() })
    })
  })
}

async function enterMap(page, width = 1180, height = 820) {
  await page.setViewportSize({ width, height })
  await page.clock.setFixedTime(WHEN)
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.mapPage))
  await page.evaluate(() => window.__pptTest.mapPage.selectLiveIsland())
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('[data-page="map"]')).toBeVisible()
}

async function metrics(page) {
  return page.locator(AREA).evaluate(area => {
    const canvas = area.querySelector('canvas')
    const box = area.getBoundingClientRect()
    const css = getComputedStyle(area)
    const border = ['Left', 'Top', 'Right', 'Bottom'].map(edge => parseFloat(css['border' + edge + 'Width']))
    const c = canvas.getBoundingClientRect()
    return {
      inner: [box.left + border[0], box.top + border[1], box.right - border[2], box.bottom - border[3]],
      canvas: [c.left, c.top, c.right, c.bottom],
      buffer: [canvas.width, canvas.height],
      dpr: devicePixelRatio,
      container: document.querySelector('.ppt-shell').getBoundingClientRect().width,
      first: area.firstElementChild === canvas,
      pointer: getComputedStyle(canvas).pointerEvents,
      z: getComputedStyle(canvas).zIndex,
      hidden: canvas.getAttribute('aria-hidden'),
      tab: canvas.tabIndex,
    }
  })
}

for (const [width, height, ratio] of [[1440, 975, 1], [1180, 820, 2], [1024, 770, 3]]) {
  test.describe(`小島 ${width} 寬、裝置像素比 ${ratio}`, () => {
    test.use({ deviceScaleFactor: ratio })

    test('真畫布覆蓋內框，陰影趟與普通畫格符合上限，十個入口可以命中', async ({ page }, info) => {
      await capture(page)
      await enterMap(page, width, height)
      await expect(page.locator(ISLAND)).toHaveCount(1)
      const data = await metrics(page)
      for (const [i, coordinate] of data.canvas.entries()) expect(Math.abs(coordinate - data.inner[i])).toBeLessThanOrEqual(1)
      const factor = Math.min(ratio, 2)
      expect(Math.abs(data.buffer[0] - factor * (data.inner[2] - data.inner[0]))).toBeLessThanOrEqual(1)
      expect(Math.abs(data.buffer[1] - factor * (data.inner[3] - data.inner[1]))).toBeLessThanOrEqual(1)
      expect(data).toMatchObject({ dpr: ratio, first: true, pointer: 'none', z: 'auto', hidden: 'true', tab: -1 })
      const hits = await page.locator(AREA).evaluate(area => [...area.querySelectorAll('button')].map(button => [button, button.querySelector('.ppt-map-nameplate, .ppt-map-plaza__name')].every(node => {
        const { x, y, width, height } = node.getBoundingClientRect()
        return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button') === button
      })))
      expect(hits).toEqual(Array(10).fill(true))
      await page.mouse.move(1, 1)
      await expect.poll(() => page.evaluate(() => window.islandProbe.frames.some(frame => !frame.shadow))).toBe(true)
      const probe = await page.evaluate(() => window.islandProbe)
      expect(probe.attempts).toBe(1)
      expect(probe.frames[0].shadow).toBe(true)
      for (const frame of probe.frames) {
        expect(frame.triangles).toBeGreaterThan(0)
        expect(frame.calls).toBeGreaterThan(0)
        expect(frame.triangles).toBeLessThanOrEqual(60_000)
        expect(frame.calls).toBeLessThanOrEqual(80)
      }
      await record(info, '內框與畫格量測', { data, probe })
    })
  })
}

test('容器跨 1024 啟停，畫布在視窗開閉與同層縮放時保持同一張', async ({ page }) => {
  await capture(page)
  await page.addInitScript(() => {
    const style = document.createElement('style')
    style.textContent = '.ppt-shell { width: 1023px }'
    document.addEventListener('DOMContentLoaded', () => document.head.append(style))
  })
  const chunks = []
  page.on('request', request => {
    if (SCENE_CHUNK.test(request.url())) chunks.push(request.url())
  })
  await enterMap(page, 1440, 975)
  const canvas = page.locator(ISLAND)
  const resize = width => page.locator('.ppt-shell').evaluate((shell, width) => { shell.style.width = width + 'px' }, width)
  const probe = () => page.evaluate(() => ({ attempts: window.islandProbe.attempts, count: window.islandProbe.frames.length }))
  await expect(page.locator('.ppt-map-deco')).toHaveCSS('height', '96px')
  await expect(canvas).toHaveCount(0)
  expect(await probe()).toEqual({ attempts: 0, count: 0 })
  expect(chunks).toEqual([])
  await resize(1024)
  await expect(canvas).toHaveCount(1)
  await canvas.evaluate(node => { window.firstIsland = node })
  await resize(1180)
  await expect.poll(() => page.evaluate(() => window.islandProbe.frames.filter(frame => frame.shadow).length)).toBe(2)
  await page.locator(`${AREA} button`).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await canvas.evaluate(node => window.firstIsland === node)).toBe(true)
  await resize(1023)
  await expect(canvas).toHaveCount(0)
  const before = await probe()
  await page.mouse.move(5, 5)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await probe()).toEqual(before)
  await resize(1024)
  await expect(canvas).toHaveCount(1)
  expect(await canvas.evaluate(node => window.firstIsland === node)).toBe(false)
  await page.locator('.ppt-map-plaza').click()
  await expect(page.locator('[data-page=work]')).toBeVisible()
  await expect(canvas).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(canvas).toHaveCount(1)
  await page.getByRole('button', { name: '返回列表' }).click()
  await expect(canvas).toHaveCount(0)
  expect((await probe()).attempts).toBe(3)
  expect(chunks).toHaveLength(1)
})

for (const fallback of ['窄版', '減少動態', '禁用 WebGL2']) {
  test(`${fallback}保留入口與海色底`, async ({ page }) => {
    const errors = []
    const requests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => { if (SCENE_CHUNK.test(request.url())) requests.push(request.url()) })
    await capture(page)
    if (fallback === '減少動態') await page.emulateMedia({ reducedMotion: 'reduce' })
    if (fallback === '禁用 WebGL2') await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type !== 'webgl2') return getContext.call(this, type, ...args)
        window.islandProbe.attempts++
        return null
      }
    })
    await enterMap(page, fallback === '窄版' ? 390 : 1180)
    await expect(page.locator('.ppt-map-list button')).toHaveCount(9)
    if (fallback !== '窄版') {
      await expect(page.locator(`${AREA} .ppt-map-nameplate`)).toHaveCount(9)
      await expect(page.locator(AREA)).toHaveCSS('background-color', 'rgb(142, 198, 222)')
      await expect(page.locator(`${AREA} svg`)).toHaveCount(0)
      await expect(page.locator(`${AREA} img`)).toHaveCount(11)
      await page.locator(`${AREA} img`).evaluateAll(images => Promise.all(images.map(img => img.decode())))
      await expect(page.locator(`${AREA} .ppt-town-shadow:visible`)).toHaveCount(18)
      await expect(page.locator(`${AREA} .ppt-map-plaza .ppt-town-shadow`)).toHaveCount(0)
    }
    const target = fallback === '窄版' ? '.ppt-map-list button' : `${AREA} button`
    await page.locator(target).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    const expected = Number(fallback === '禁用 WebGL2')
    await expect.poll(() => page.evaluate(() => window.islandProbe.attempts)).toBe(expected)
    expect(requests).toHaveLength(expected)
    await expect(page.locator(ISLAND)).toHaveCount(0)
    expect(await page.evaluate(() => window.islandProbe.frames)).toEqual([])
    expect(errors).toEqual([])
  })
}

async function imagePixels(page, screenshot, points) {
  return page.evaluate(async ({ url, points }) => {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data])
  }, { url: 'data:image/png;base64,' + screenshot.toString('base64'), points })
}

test('疊層：保持名牌 RGBA 和點擊，名牌外的海與陸可分辨', async ({ page }, info) => {
  await enterMap(page)
  const canvas = page.locator(ISLAND)
  await expect(canvas).toHaveCount(1)
  const points = await page.locator(AREA).evaluate(area => {
    const plates = [...area.querySelectorAll('.ppt-map-nameplate, .ppt-map-plaza__name')].map(plate => {
      const rect = plate.getBoundingClientRect()
      return [Math.floor(rect.left + 4), Math.floor(rect.top + rect.height / 2)]
    })
    const { x, y, width, height } = area.getBoundingClientRect()
    return [...plates, [Math.floor(x + width * .015), Math.floor(y + height * .25)], [Math.floor(x + width * .4), Math.floor(y + height * .35)]]
  })
  const withCanvas = await page.screenshot({ path: info.outputPath('真畫布.png') })
  await canvas.evaluate(node => { node.style.visibility = 'hidden' })
  const withoutCanvas = await page.screenshot({ path: info.outputPath('隱藏畫布.png') })
  await canvas.evaluate(node => { node.style.visibility = '' })
  const before = await imagePixels(page, withCanvas, points)
  const after = await imagePixels(page, withoutCanvas, points)
  const hit = await page.locator(AREA).evaluate(area => [...area.querySelectorAll('button')].map(button => {
    const { x, y, width, height } = button.querySelector('.ppt-map-nameplate, .ppt-map-plaza__name').getBoundingClientRect()
    return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button') === button
  }))
  await record(info, '取樣座標與 RGBA', { points, before, after, hit })
  expect.soft(before.slice(0, 10)).toEqual(after.slice(0, 10))
  expect.soft(hit).toEqual(Array(10).fill(true))
  expect(before[10]).not.toEqual(before[11])
  expect(before[11]).not.toEqual(after[11])
})

test('淡影：真草地維持綠分量，受控畫布逐通道驗相乘', async ({ page }, info) => {
  await enterMap(page)
  await expect(page.locator(ISLAND)).toHaveCount(1)
  await page.addStyleTag({ content: '.ppt-town-shadow { visibility: hidden }' })
  const candidates = await page.locator(AREA).evaluate(area => [...area.querySelectorAll('.ppt-map-building')].flatMap((button, index) => {
    const r = button.getBoundingClientRect()
    return [-50, -45, 45, 50].map(dx => ({ index, point: [Math.floor(r.left + r.width / 2 + dx), Math.floor(r.bottom - 8)] }))
  }))
  const bare = await page.screenshot({ path: info.outputPath('草地原色.png') })
  const ground = await imagePixels(page, bare, candidates.map(candidate => candidate.point))
  const candidate = ground.findIndex(([r, g, b]) => g > r + 25 && g > b + 10)
  expect(candidate).toBeGreaterThanOrEqual(0)
  const { index, point } = candidates[candidate]
  const entry = page.locator(`${AREA} .ppt-map-building`).nth(index)
  const tint = [203, 207, 214]
  const baseGreen = [80, 195, 110]
  const putShadow = () => entry.evaluate((button, { point, tint }) => {
    const r = button.getBoundingClientRect()
    const css = getComputedStyle(button)
    const x = point[0] - r.left - parseFloat(css.borderLeftWidth) - 4
    const y = point[1] - r.top - parseFloat(css.borderTopWidth) - 4
    const shadow = document.createElement('span')
    shadow.dataset.islandShadowTest = ''
    shadow.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:9px;height:9px;background:rgb(${tint.join(',')});mix-blend-mode:multiply;pointer-events:none`
    button.append(shadow)
  }, { point, tint })
  const removeShadow = () => entry.locator('[data-island-shadow-test]').evaluate(node => node.remove())
  await putShadow()
  const shaded = await page.screenshot({ path: info.outputPath('草地相乘.png') })
  const [realShade] = await imagePixels(page, shaded, [point])
  expect.soft(realShade[1]).toBeGreaterThan(Math.max(realShade[0], realShade[2]))
  expect.soft(realShade[1]).toBeLessThan(ground[candidate][1])
  await removeShadow()

  await page.locator(AREA).evaluate((area, bg) => {
    area.querySelector('canvas').style.visibility = 'hidden'
    const canvas = document.createElement('canvas')
    canvas.className = 'ppt-map-island'
    canvas.setAttribute('aria-hidden', 'true')
    const context = canvas.getContext('2d')
    context.fillStyle = 'rgb(' + bg.join(',') + ')'
    context.fillRect(0, 0, canvas.width, canvas.height)
    area.prepend(canvas)
  }, baseGreen)
  const controlled = await page.screenshot({ path: info.outputPath('受控綠底.png') })
  await putShadow()
  const controlledShade = await page.screenshot({ path: info.outputPath('受控相乘.png') })
  const [before] = await imagePixels(page, controlled, [point])
  const [after] = await imagePixels(page, controlledShade, [point])
  const result = baseGreen.map((value, i) => value * tint[i] / 255)
  const layers = await page.locator(AREA).evaluate(area => {
    const properties = ['z-index', 'opacity', 'filter', 'transform', 'isolation', 'mix-blend-mode', 'will-change', 'contain']
    const elements = new Set(area.querySelectorAll('button, .ppt-map-nameplate, .ppt-map-plaza__name, .ppt-town-building-art, .ppt-town-plaza-art'))
    for (let node = area.querySelector('[data-island-shadow-test]').parentElement; node; node = node.parentElement) {
      elements.add(node)
      if (node === area) break
    }
    return [...elements].map(node => ({
      class: node.className, styles: Object.fromEntries(properties.map(property => [property, getComputedStyle(node).getPropertyValue(property)])),
    }))
  })
  await record(info, '真草地、受控 RGBA 與共同祖先', { point, index, ground: ground[candidate], realShade, before, after, result, layers })
  expect(before).toEqual([...baseGreen, 255])
  for (const [i, value] of result.entries()) expect.soft(Math.abs(after[i] - value)).toBeLessThanOrEqual(3)
  for (const { styles } of layers) {
    expect(styles).toMatchObject({
      'z-index': 'auto', opacity: '1', filter: 'none', transform: 'none',
      isolation: 'auto', 'mix-blend-mode': 'normal', 'will-change': 'auto',
    })
    expect(styles.contain).not.toMatch(/layout|paint|content|strict/)
  }
})

test('失去繪圖環境時清掉畫布、停止繪製，縮放與操作不重試', async ({ page }) => {
  await capture(page)
  await enterMap(page)
  const canvas = page.locator(ISLAND)
  await expect(canvas).toHaveCount(1)
  await canvas.evaluate(node => node.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
  await expect(canvas).toHaveCount(0)
  const before = await page.evaluate(() => window.islandProbe)
  await page.setViewportSize({ width: 1200, height: 840 })
  await page.locator(`${AREA} button`).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => window.islandProbe)).toEqual(before)
  await expect(canvas).toHaveCount(0)
})

test('延遲載入：初次隱藏、零尺寸及匯入未回就離頁時都不建畫布', async ({ page }) => {
  await capture(page)
  await page.addInitScript(() => {
    const style = document.createElement('style')
    style.id = 'test-zero-map'
    style.textContent = '.ppt-map-area { display: none }'
    document.addEventListener('DOMContentLoaded', () => document.head.append(style))
  })
  let requested = false
  let release
  const delay = new Promise(resolve => { release = resolve })
  await page.route(SCENE_CHUNK, async route => {
    requested = true
    await delay
    await route.continue()
  })
  try {
    await enterMap(page)
    const area = page.locator(AREA)
    await expect(area).toBeHidden()
    expect(requested).toBe(false)
    await page.locator('#test-zero-map').evaluate(style => { style.textContent = '.ppt-map-area { height: 2px }' })
    await expect(area).toHaveCSS('height', '2px')
    expect(requested).toBe(false)
    await page.locator('#test-zero-map').evaluate(style => style.remove())
    await expect.poll(() => requested).toBe(true)
    await page.evaluate(() => window.__pptTest.shell.navigate('work'))
    await expect(area).toHaveCount(0)
    const loaded = page.waitForResponse(SCENE_CHUNK)
    release()
    await loaded
    expect(await page.evaluate(() => window.islandProbe.attempts)).toBe(0)
    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    await expect(page.locator(ISLAND)).toHaveCount(1)
    expect(await page.evaluate(() => window.islandProbe.attempts)).toBe(1)
  } finally {
    release()
  }
})

for (const pending of [0, 1]) {
  test(`佇列 ${pending} 筆：整筆資料、同步摘要及既有文字不受地圖層影響`, async ({ page, baseURL }, info) => {
    const requests = []
    page.on('request', event => requests.push(event.url()))
    // 先斷開動態以取同頁文字、可及和焦點基準，再在相同 DOM 啟動真的畫布。
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await enterMap(page)
    if (pending) await page.evaluate(() => window.__pptTest.demoClass.createPending(1))
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: true }))
    await expect(page.locator('[data-banner=offline]')).toContainText(`待送 ${pending ? 1 : 0} 筆`)
    await expect(page.locator('[data-sync-kind]')).toHaveCount(1)
    await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('離線')
    const queue = () => page.evaluate(() => window.__pptTest.shell.snapshot())
    const initial = await queue()
    expect(initial.records).toHaveLength(pending)
    expect(initial.summary.q).toBe(pending)

    const map = page.locator('.ppt-map-page')
    const backdrop = map.locator('img.ppt-map-backdrop')
    await expect(backdrop).toHaveCount(1)
    await expect(backdrop).toHaveAttribute('alt', '')
    await expect(backdrop).toHaveAttribute('aria-hidden', 'true')
    expect(await backdrop.evaluate(async image => {
      await image.decode()
      return image.naturalWidth
    })).toBeGreaterThan(0)
    const accessibility = await map.ariaSnapshot()
    const screenText = () => map.evaluate(root => ({
      text: root.innerText,
      names: [...root.querySelectorAll('[title], [aria-label], [alt], [aria-live]')]
        .filter(element => !element.matches('img.ppt-map-backdrop[alt=""][aria-hidden="true"]'))
        .map(element => element.outerHTML),
    }))
    const enterKeys = () => page.locator(`${AREA} button`).evaluateAll(buttons => buttons.map(button => button.innerText))
    const text = await screenText()
    const keys = await enterKeys()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const canvas = page.locator(ISLAND)
    await expect(canvas).toHaveCount(1)
    await expect(backdrop).toHaveCount(0)
    expect(await map.ariaSnapshot()).toEqual(accessibility)
    expect(await screenText()).toEqual(text)

    await page.locator(`${AREA} button`).first().focus()
    const seen = []
    for (let index = 0; index < keys.length; index++) {
      seen.push(await page.evaluate(() => document.activeElement.innerText))
      await page.keyboard.press('Tab')
    }
    expect(seen).toEqual(keys)
    const snapshots = [await queue()]
    await page.locator(`${AREA} button`).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    snapshots.push(await queue())
    await page.locator('.ppt-map-plaza').click()
    await expect(page.locator('[data-page=work]')).toBeVisible()
    snapshots.push(await queue())
    await page.evaluate(() => window.__pptTest.shell.navigate('map'))
    await expect(canvas).toHaveCount(1)
    await page.setViewportSize({ width: 390, height: 888 })
    await expect(canvas).toHaveCount(0)
    snapshots.push(await queue())
    await page.setViewportSize({ width: 1180, height: 820 })
    await expect(canvas).toHaveCount(1)
    await page.locator('.ppt-map-entry input').check()
    await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('work')
    snapshots.push(await queue())
    expect(snapshots).toEqual(Array(snapshots.length).fill(initial))
    expect(requests.filter(url => new URL(url).origin !== new URL(baseURL).origin)).toEqual([])
    await record(info, '逐步完整佇列和同步摘要', { initial, snapshots, requests, seen })
  })
}

test('正式選班相同路徑：未進班、直接工作、窄地圖皆不載入場景，回寬只下載一次', async ({ page }, info) => {
  const requests = []
  page.on('request', request => { if (SCENE_CHUNK.test(request.url())) requests.push(request.url()) })
  await capture(page)
  await enterMap(page, 390, 888)
  await expect(page.locator('.ppt-map-deco')).toBeVisible()
  expect(requests).toEqual([])
  await page.locator('.ppt-map-entry input').check()
  await expect.poll(() => page.evaluate(() => window.__pptTest.mapPage.readEntryPage())).toBe('work')
  // 先離開目前的地圖，讓下一次載入仍可在寬版驗證。
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('[data-page=work]')).toBeVisible()
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.mapPage))
  await page.evaluate(() => window.__pptTest.mapPage.selectLiveIsland())
  await expect(page.locator('.ppt-app')).toHaveAttribute('data-app-status', 'ready')
  await expect(page.locator('[data-page=map]')).toHaveCount(0)
  expect(requests).toEqual([])
  await page.evaluate(() => window.__pptTest.mapPage.reenter())
  await expect(page.locator('[data-page=work]')).toBeVisible()
  expect(requests).toEqual([])
  expect(await page.evaluate(() => window.islandProbe.attempts)).toBe(0)
  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(page.locator(ISLAND)).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 888 })
  await expect(page.locator(ISLAND)).toHaveCount(0)
  await page.setViewportSize({ width: 1180, height: 820 })
  await expect(page.locator(ISLAND)).toHaveCount(1)
  expect(requests).toHaveLength(1)
  await record(info, '場景區塊請求', requests)
})
