import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const CANVAS = '.ppt-map-island'
test.use({
  viewport: { width: 1180, height: 820 },
  timezoneId: 'Asia/Taipei',
})

async function enter(page, mode) {
  await page.clock.setFixedTime(new Date('2026-11-15T09:00:00+08:00'))
  await page.addInitScript(mode => {
    const prototype = WebGL2RenderingContext.prototype
    const fenceSync = prototype.fenceSync
    const clientWaitSync = prototype.clientWaitSync
    const deleteSync = prototype.deleteSync
    const samples = new Map()
    window.waveProbe = { frames: [], measurements: [], fences: 0, deleted: 0, active: 0 }
    prototype.fenceSync = function (...args) {
      const fence = fenceSync.apply(this, args)
      if (fence) {
        samples.set(fence, performance.now())
        window.waveProbe.fences++
        window.waveProbe.active++
      }
      return fence
    }
    prototype.clientWaitSync = function (fence, ...args) {
      switch (mode) {
        case 'fast': return this.ALREADY_SIGNALED
        case 'slow': return performance.now() - samples.get(fence) >= 80 ? this.CONDITION_SATISFIED : this.TIMEOUT_EXPIRED
        case 'hold': return window.releaseGpu ? this.CONDITION_SATISFIED : this.TIMEOUT_EXPIRED
        default: return clientWaitSync.call(this, fence, ...args)
      }
    }
    prototype.deleteSync = function (fence) {
      if (samples.delete(fence)) {
        window.waveProbe.deleted++
        window.waveProbe.active--
      }
      return deleteSync.call(this, fence)
    }
    document.addEventListener('ppt:island-frame', event => window.waveProbe.frames.push({ at: performance.now(), ...event.detail }))
    document.addEventListener('ppt:island-wave-measurement', event => window.waveProbe.measurements.push(event.detail))
  }, mode)
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(() => window.__pptTest.mapPage.selectLiveIsland())
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator(CANVAS)).toBeVisible()
}

const snapshot = page => page.evaluate(() => window.waveProbe)
const resize = (page, width) => page.locator('.ppt-shell').evaluate((shell, width) => { shell.style.width = width + 'px' }, width)
const input = page => page.mouse.move(5, 5)
const waveFrames = frames => frames.filter(frame => !frame.shadow && frame.seconds > 0)

async function evidence(info, name, value) {
  const path = info.outputPath(name + '.json')
  await writeFile(path, JSON.stringify(value, null, 2))
  await info.attach(name, { path, contentType: 'application/json' })
}

for (const mode of ['fast', 'slow', 'real']) {
  test('真 WebGL2 繪製與波動取樣 ' + mode, async ({ page }, info) => {
    test.setTimeout(45_000)
    await enter(page, mode)
    expect((await snapshot(page)).fences).toBe(0)
    const device = await page.locator(CANVAS).evaluate(canvas => {
      const gl = canvas.getContext('webgl2')
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      return {
        renderer: gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
        webgl: gl.getParameter(gl.VERSION),
        dpr: devicePixelRatio,
        size: [innerWidth, innerHeight],
      }
    })

    await resize(page, 1150)
    await expect.poll(async () => (await snapshot(page)).frames.length).toBe(2)
    expect((await snapshot(page)).fences).toBe(0)
    await input(page)
    await expect.poll(async () => (await snapshot(page)).measurements.length).toBe(1)
    const state = await snapshot(page)
    const [measurement] = state.measurements
    expect(measurement).toMatchObject({ reason: 'median', samples: [expect.any(Number), expect.any(Number), expect.any(Number)] })
    expect(state.fences).toBe(3)
    expect(state.deleted).toBe(3)
    expect(state.active).toBe(0)
    expect(state.frames.slice(0, 2).map(frame => [frame.seconds, frame.shadow])).toEqual([[0, true], [0, true]])
    if (mode === 'fast') {
      expect(measurement.slow).toBe(false)
      await expect.poll(async () => waveFrames((await snapshot(page)).frames).length).toBeGreaterThan(3)
      await page.waitForTimeout(1100)
      const frames = waveFrames((await snapshot(page)).frames)
      const maxPerSecond = Math.max(...frames.map(frame => frames.filter(other => other.at >= frame.at && other.at - frame.at < 1000).length))
      expect(maxPerSecond).toBeLessThanOrEqual(30)
      await page.waitForTimeout(12_100)
      const idle = await snapshot(page)
      await page.waitForTimeout(350)
      expect(await snapshot(page)).toEqual(idle)
      await evidence(info, '波動速率及閒置畫格', { maxPerSecond, frames, idle: idle.frames.length })
    }
    if (mode === 'slow') {
      expect(measurement.slow).toBe(true)
      expect(waveFrames(state.frames)).toHaveLength(3)
      await page.keyboard.press('Shift')
      await page.waitForTimeout(12_100)
      expect(await snapshot(page)).toEqual(state)
      await resize(page, 1180)
      await expect.poll(async () => (await snapshot(page)).frames.length).toBe(state.frames.length + 1)
      const phase = state.frames.at(-1).seconds
      expect((await snapshot(page)).frames.at(-1)).toMatchObject({ seconds: phase, shadow: true })
      await resize(page, 1023)
      await expect(page.locator(CANVAS)).toHaveCount(0)
      await resize(page, 1180)
      await expect(page.locator(CANVAS)).toHaveCount(1)
      await page.keyboard.press('Shift')
      expect((await snapshot(page)).frames.at(-1)).toMatchObject({ seconds: phase, shadow: true })
      await expect.poll(async () => (await snapshot(page)).frames.length).toBe(state.frames.length + 2)
      expect((await snapshot(page)).fences).toBe(3)
      await page.evaluate(() => window.__pptTest.shell.navigate('work'))
      await expect(page.locator(CANVAS)).toHaveCount(0)
      await page.evaluate(() => window.__pptTest.shell.navigate('map'))
      await expect(page.locator(CANVAS)).toHaveCount(1)
      expect((await snapshot(page)).frames.at(-1)).toMatchObject({ seconds: 0, shadow: true })
      await page.keyboard.press('Shift')
      await expect.poll(async () => (await snapshot(page)).measurements.length).toBe(2)
    }

    await expect(page.locator(CANVAS)).toHaveCount(1)
    await expect(page.locator('.ppt-map-backdrop')).toHaveCount(0)
    await evidence(info, 'GPU 與真畫格', { device, before: state, after: await snapshot(page) })
    if (mode === 'slow') await page.screenshot({ path: info.outputPath('1180-慢機仍顯示畫布.png') })
  })
}

test('前三張未回不送第四張，逾時後保留畫布', async ({ page }, info) => {
  await enter(page, 'hold')
  await input(page)
  await expect.poll(async () => (await snapshot(page)).fences).toBe(3)
  expect((await snapshot(page)).measurements).toEqual([])
  await page.waitForTimeout(300)
  expect(waveFrames((await snapshot(page)).frames)).toHaveLength(3)
  await expect.poll(async () => (await snapshot(page)).measurements).toEqual([{ slow: true, reason: 'timeout', samples: [null, null, null] }])
  const state = await snapshot(page)
  expect(state.active).toBe(0)
  expect(state.deleted).toBe(3)
  await expect(page.locator(CANVAS)).toHaveCount(1)
  await evidence(info, '未決及逾時畫格', state)
})

for (const reason of ['narrow', 'lost', 'leave', 'hidden', 'out-of-view']) {
  test('待決 GPU 訊號隨畫布生命週期清理 ' + reason, async ({ page }, info) => {
    await enter(page, 'hold')
    await input(page)
    await expect.poll(async () => (await snapshot(page)).fences).toBe(3)

    if (reason === 'narrow') await resize(page, 1023)
    if (reason === 'lost') await page.locator(CANVAS).evaluate(canvas => canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
    if (reason === 'leave') await page.evaluate(() => window.__pptTest.shell.navigate('work'))
    if (reason === 'hidden') {
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }
    if (reason === 'out-of-view') {
      await page.locator(CANVAS).evaluate(node => {
        const area = node.parentElement
        area.style.top = '1000px'
      })
    }

    await expect.poll(async () => (await snapshot(page)).deleted).toBe(3)
    const state = await snapshot(page)
    expect(state.active).toBe(0)
    expect(state.measurements).toEqual([])
    await page.evaluate(() => { window.releaseGpu = true })
    await page.waitForTimeout(1100)
    expect(await snapshot(page)).toEqual(state)
    if (reason === 'hidden' || reason === 'out-of-view') {
      await expect(page.locator(CANVAS)).toHaveCount(1)
    } else {
      await expect(page.locator(CANVAS)).toHaveCount(0)
    }
    await evidence(info, '回收後畫格與探針', state)
  })
}
