import { createWaveMeter } from './island-wave-meter.js'

const IDLE_MS = 12_000
const FRAME_MS = 1000 / 30
const INPUT_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']

// 觀察版面資格。每次重新顯示地圖時，場景、視口觀察和繪製排程各自建立。
export function watchIsland(area, { load, readLayout, onFallback = () => {} }) {
  const doc = area.ownerDocument
  const browser = doc.defaultView
  const motion = browser.matchMedia('(prefers-reduced-motion: reduce)')
  let session
  let stopped = false
  let failed = false
  let waveDecision = null
  let waveTime = 0

  const currentLayout = () => readLayout(area)

  function refresh() {
    if (stopped) return
    const layout = currentLayout()
    if (!layout) failed = false
    if (!layout || motion.matches || failed) {
      session?.dispose()
      session = null
      onFallback(Boolean(layout))
      return
    }
    onFallback(false)
    if (!session) session = beginSession()
    session.update(layout)
  }

  function beginSession() {
    const listeners = new AbortController()
    const startedAt = browser.performance.now() - waveTime * 1000
    let inView = false
    let closed = false
    let attempted = false
    let scene
    let latest
    let frame = null
    let needsDraw = false
    let lastInput = -Infinity
    let lastDraw = -Infinity
    const meter = createWaveMeter(browser, result => {
      if (!canDraw() || !currentLayout()) return
      waveDecision = result
      scene?.reportWaveMeasurement?.(result)
      schedule()
    })

    function cancelFrame() {
      if (frame === null) return
      browser.cancelAnimationFrame(frame)
      frame = null
    }

    function dispose() {
      if (closed) return
      closed = true
      cancelFrame()
      meter.reset()
      listeners.abort()
      intersection.disconnect()
      scene?.dispose()
      scene = null
    }

    function fail() {
      if (closed) return
      dispose()
      failed = Boolean(currentLayout())
      refresh()
    }

    function update(layout) {
      if (closed) return
      const ratio = Math.min(browser.devicePixelRatio || 1, 2)
      if (latest?.key === layout.key && latest.width === layout.width && latest.height === layout.height && latest.ratio === ratio) return
      latest = { ...layout, ratio }
      if (scene) resize()
    }

    function resize() {
      try {
        scene.resize(latest)
        needsDraw = true
        schedule()
      } catch {
        fail()
      }
    }

    const canDraw = () => !closed && inView && !doc.hidden
    const canWave = now => !waveDecision?.slow && meter.canSample() && now - lastInput < IDLE_MS

    function schedule() {
      if (!canDraw() || !scene) {
        cancelFrame()
        if (!canDraw()) meter.reset()
        return
      }
      if (frame === null && (needsDraw || canWave(browser.performance.now()))) {
        frame = browser.requestAnimationFrame(draw)
      }
    }

    function draw(now) {
      frame = null
      if (!canDraw()) return
      const wave = canWave(now)
      if (needsDraw || (wave && now - lastDraw >= FRAME_MS)) {
        try {
          if (needsDraw) scene.draw(waveTime)
          else {
            const nextWave = (now - startedAt) / 1000
            if (nextWave > waveTime) {
              waveTime = nextWave
              const render = () => scene.draw(waveTime)
              if (waveDecision || !scene.observeCompletion) render()
              else meter.measure(render, scene.observeCompletion)
            }
          }
          lastDraw = now
          needsDraw = false
        } catch {
          fail()
          return
        }
      }
      schedule()
    }

    async function start() {
      if (!canDraw() || attempted || !currentLayout()) return
      attempted = true
      try {
        const { createIsland } = await load()
        if (closed) return
        const layout = currentLayout()
        if (!layout || motion.matches) {
          refresh()
          return
        }
        if (!canDraw()) {
          attempted = false
          return
        }
        update(layout)
        scene = createIsland(area, fail)
        if (scene) resize()
        else fail()
      } catch {
        fail()
      }
    }

    const intersection = new browser.IntersectionObserver(([entry]) => {
      if (closed) return
      inView = entry.isIntersecting
      if (inView) start()
      schedule()
    })
    intersection.observe(area)

    const options = { passive: true, signal: listeners.signal }
    for (const event of INPUT_EVENTS) {
      browser.addEventListener(event, () => {
        if (!canDraw()) return
        lastInput = browser.performance.now()
        schedule()
      }, options)
    }
    doc.addEventListener('visibilitychange', () => {
      start()
      schedule()
    }, options)

    return { update, dispose }
  }

  // 地圖卡隱藏後仍須偵測容器回寬。這組觀察只讀版面，繪製觀察隨當次場景釋放。
  const resize = new browser.ResizeObserver(refresh)
  resize.observe(area)
  browser.addEventListener('resize', refresh)
  motion.addEventListener('change', refresh)
  refresh()

  return () => {
    if (stopped) return
    stopped = true
    resize.disconnect()
    browser.removeEventListener('resize', refresh)
    motion.removeEventListener('change', refresh)
    session?.dispose()
  }
}
