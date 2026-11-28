import { expect, test } from '@playwright/test'

const AREA = '.ppt-map-area'
const ISLAND = `${AREA} > canvas`
const WHEN = new Date('2026-11-15T09:00:00+08:00')
const SCENE_CHUNK = /island-scene-[\w-]+\.js$/

test.use({ timezoneId: 'Asia/Taipei' })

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
      const hits = await page.locator(AREA).evaluate(area => [...area.querySelectorAll('button')].map(button => [button, button.firstElementChild].every(node => {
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
      await info.attach('內框與畫格量測', { body: JSON.stringify({ data, probe }, null, 2), contentType: 'application/json' })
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
      await expect(page.locator(`${AREA} img, ${AREA} svg`)).toHaveCount(0)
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
