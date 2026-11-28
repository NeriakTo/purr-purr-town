import { describe, expect, it, vi } from 'vitest'
import { watchIsland } from './island-lifecycle.js'

function setup({ width = 0, reduced = false } = {}) {
  let now = 0
  let next = 0
  const frames = new Map()
  const media = Object.assign(new EventTarget(), { matches: reduced })
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const size = { width, height: 450 }
  let resize
  const intersections = []
  const browser = Object.assign(new EventTarget(), {
    matchMedia: () => media,
    performance: { now: () => now },
    devicePixelRatio: 1,
    requestAnimationFrame: fn => (frames.set(++next, fn), next),
    cancelAnimationFrame: id => frames.delete(id),
    ResizeObserver: class {
      constructor(fn) { resize = fn; this.disconnect = vi.fn(); observeSize.push(this) }
      observe() {}
    },
    IntersectionObserver: class {
      constructor(fn) { this.fn = fn; this.disconnect = vi.fn(); intersections.push(this) }
      observe() {}
    },
  })
  const observeSize = []
  const area = { ownerDocument: doc }
  doc.defaultView = browser
  const readLayout = () => size.width > 0 && size.height > 0 ? { ...size, key: 'layout' } : null
  const loaded = []
  const scenes = []
  const load = vi.fn(() => new Promise((resolve, reject) => loaded.push({ resolve, reject })))
  const createIsland = vi.fn((_area, onLost) => {
    const scene = { resize: vi.fn(), draw: vi.fn(), dispose: vi.fn(), onLost }
    scenes.push(scene)
    return scene
  })
  const start = () => watchIsland(area, { load, readLayout })
  return {
    browser, doc, media, frames, observeSize, intersections, scenes, load, createIsland, start,
    change(width, height = 450) { Object.assign(size, { width, height }); resize() },
    intersect(value) { intersections.at(-1).fn([{ isIntersecting: value }]) },
    reduce(value) { media.matches = value; media.dispatchEvent(new Event('change')) },
    async loadAt(i) { loaded[i].resolve({ createIsland }); await Promise.resolve() },
    async failAt(i) { loaded[i].reject(new Error('load failed')); await Promise.resolve() },
    step(ms) {
      now += ms
      const batch = [...frames.values()]
      frames.clear()
      for (const fn of batch) fn(now)
    },
  }
}

describe('即時小島的啟停', () => {
  it('初次隱藏、零尺寸、減少動態都不匯入和排程，回寬，每次只建一張', async () => {
    const h = setup({ reduced: true })
    const stop = h.start()
    h.change(700)
    expect(h.load).not.toHaveBeenCalled()
    h.reduce(false)
    h.intersect(true)
    await h.loadAt(0)
    expect(h.createIsland).toHaveBeenCalledTimes(1)
    h.step(16)
    expect(h.scenes[0].draw).toHaveBeenCalledWith(0)
    h.change(715)
    h.change(715)
    h.step(16)
    expect(h.scenes[0].resize).toHaveBeenCalledTimes(2)
    h.change(710, 0)
    expect(h.scenes[0].dispose).toHaveBeenCalledTimes(1)
    expect(h.intersections[0].disconnect).toHaveBeenCalledTimes(1)
    expect(h.frames.size).toBe(0)
    h.change(730)
    h.intersect(true)
    await h.loadAt(1)
    expect(h.createIsland).toHaveBeenCalledTimes(2)
    h.reduce(true)
    expect(h.scenes[1].dispose).toHaveBeenCalledTimes(1)
    stop()
    expect(h.observeSize[0].disconnect).toHaveBeenCalledTimes(1)
    expect(h.frames.size).toBe(0)
  })

  it('縮放保留上一格，並在同一個繪製回呼套用最新尺寸與重畫', async () => {
    const h = setup({ width: 700 })
    const stop = h.start()
    h.intersect(true)
    await h.loadAt(0)
    h.step(16)
    const [{ resize, draw }] = h.scenes
    const calls = []
    resize.mockImplementation(({ width }) => { calls.push(['resize', width]) })
    draw.mockImplementation(seconds => { calls.push(['draw', seconds]) })

    h.change(710)
    h.change(720)
    expect(calls).toEqual([])
    expect(h.frames.size).toBe(1)
    h.step(16)
    expect(calls).toEqual([['resize', 720], ['draw', 0]])
    stop()
  })

  it('舊匯入、舊觀察器及離頁後的回呼不掛載也不繪製', async () => {
    const h = setup({ width: 700 })
    const stop = h.start()
    h.intersect(true)
    h.change(0)
    h.change(700)
    h.intersect(true)
    h.intersections[0].fn([{ isIntersecting: false }])
    await h.loadAt(0)
    expect(h.createIsland).not.toHaveBeenCalled()
    await h.loadAt(1)
    const lateFrame = [...h.frames.values()][0]
    stop()
    stop()
    lateFrame(34)
    h.browser.dispatchEvent(new Event('keydown'))
    expect(h.frames.size).toBe(0)
    expect(h.scenes[0].dispose).toHaveBeenCalledTimes(1)
    expect(h.scenes[0].draw).not.toHaveBeenCalled()
  })

  it('操作後每秒最多 30 張，12 秒閒置、隱藏和離開視口皆停畫，縮放可再畫', async () => {
    const h = setup({ width: 700 })
    const stop = h.start()
    h.intersect(true)
    await h.loadAt(0)
    const [{ draw }] = h.scenes
    h.step(0)
    expect(h.frames.size).toBe(0)
    h.browser.dispatchEvent(new Event('keydown'))
    for (let n = 0; n < 1000; n++) h.step(1)
    expect(draw.mock.calls.length - 1).toBeGreaterThan(0)
    expect(draw.mock.calls.length - 1).toBeLessThanOrEqual(30)
    h.doc.hidden = true
    h.doc.dispatchEvent(new Event('visibilitychange'))
    expect(h.frames.size).toBe(0)
    h.doc.hidden = false
    h.doc.dispatchEvent(new Event('visibilitychange'))
    h.intersect(false)
    expect(h.frames.size).toBe(0)
    h.intersect(true)
    h.step(11500)
    const idle = draw.mock.calls.length
    h.step(5000)
    expect(draw).toHaveBeenCalledTimes(idle)
    expect(h.frames.size).toBe(0)
    h.change(730)
    h.step(16)
    expect(draw).toHaveBeenCalledTimes(idle + 1)
    stop()
  })

  it.each(['import', 'renderer', 'webgl', 'context', 'resize', 'draw'])('%s 失敗保留既有畫面且同次顯示不重試', async mode => {
    const h = setup({ width: 700 })
    const stop = h.start()
    if (mode === 'renderer') h.createIsland.mockImplementationOnce(() => { throw new Error('renderer') })
    if (mode === 'webgl') h.createIsland.mockReturnValueOnce(null)
    h.intersect(true)
    if (mode === 'import') await h.failAt(0)
    else await h.loadAt(0)
    if (mode === 'context') h.scenes[0].onLost()
    if (mode === 'resize') h.scenes[0].resize.mockImplementationOnce(() => { throw new Error('resize') })
    if (mode === 'draw') h.scenes[0].draw.mockImplementationOnce(() => { throw new Error('draw') })
    h.change(720)
    h.step(34)
    expect(h.frames.size).toBe(0)
    expect(h.load).toHaveBeenCalledTimes(1)
    if (h.scenes.length) expect(h.scenes[0].dispose).toHaveBeenCalledTimes(1)
    stop()
  })
})
