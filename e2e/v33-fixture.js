import process from 'node:process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'

export const DEMO_DAY = new Date('2026-12-31T15:58:00Z')
export const READY = '.ppt-app[data-app-status="ready"]'
export const LOADING = '.ppt-loading-screen'
export const SITE_ERROR = '.ppt-site-error'
export const LOCAL_ERROR = '讀不到這台裝置上的資料，請重新整理頁面'
export const BASE = './'
export const CLASS_B = { accountId: '00000000-0000-4000-8000-00000000a001', classId: '00000000-0000-4000-8000-00000000c002' }

export async function trackWrites(page) {
  const writes = []
  const backend = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(backend.hostname).toBe('127.0.0.1')
  await page.route(url => url.origin === backend.origin && !['/', '/purr-purr-town/'].includes(url.pathname), async route => {
    const method = route.request().method()
    if (method === 'GET' || method === 'HEAD') return route.continue()
    writes.push({ method, path: new URL(route.request().url()).pathname })
    await route.abort()
  })
  return writes
}

// 狀態分別掛在各頁，測試只攔截指定的本機唯讀請求，並明確放行原結果。
export function installReadGate({ kind, hold = true, reject = false }) {
  const proto = kind === 'open' ? IDBFactory.prototype : kind === 'students'
    ? IDBIndex.prototype : IDBObjectStore.prototype
  const method = kind === 'open' ? 'open' : kind === 'tasks' || kind === 'students' ? 'getAll' : 'get'
  const original = proto[method]
  const gate = { hold, reject, requests: [] }
  window.__v33ReadGate = gate
  if (kind === 'open') window.__v33OpenGate = gate
  proto[method] = function (...args) {
    const key = args[0]
    const matches = kind === 'open' ? key === 'ppt-revamp'
      : kind === 'entry' ? this.name === 'accountSettings' && key?.[1] === 'entryPage'
        : kind === 'login' ? this.name === 'localLogin'
          : kind === 'students' ? this.name === 'byClassEntity' && key?.[2] === 'student'
            : this.name === 'confirmedRows'
    if (!matches) return original.apply(this, args)
    if (gate.reject) throw new Error('測試01讀取失敗')
    const req = original.apply(this, args)
    if (!gate.hold) return req
    return new Proxy(req, {
      get(target, prop) {
        if (prop === 'addEventListener') return (event, listener, options) => target.addEventListener(event,
          event === 'success' ? () => gate.requests.push(() => listener()) : listener, options)
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
      set(target, prop, value) {
        return Reflect.set(target, prop, prop === 'onsuccess' && value
          ? () => gate.requests.push(() => value())
          : value, target)
      },
    })
  }
}

export async function waitRead(page, count = 1) {
  await expect.poll(() => page.evaluate(() => window.__v33ReadGate.requests.length)).toBe(count)
}

export async function releaseRead(page, index = 0, { keepHolding = false } = {}) {
  await page.evaluate(({ index, keepHolding }) => {
    const gate = window.__v33ReadGate
    gate.hold = keepHolding
    gate.requests.splice(index, 1)[0]()
  }, { index, keepHolding })
}

export async function boot(page, { work = true, path = BASE } = {}) {
  await page.goto(path)
  expect(new URL(page.url()).hostname).toBe('127.0.0.1')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  if (new URL(page.url()).searchParams.get('demo') !== '1') {
    await page.evaluate(() => window.__pptTest.demoClass.enter())
  }
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  if (work) {
    await page.evaluate(() => window.__pptTest.shell.navigate('work'))
    await expect(page.locator('.ppt-today__projection')).toBeVisible()
  }
}

export function snapshot(page) {
  return page.evaluate(async () => {
    const { queue, rows } = await window.__pptTest.studentMode.inspect()
    return { queue, rows, drafts: await window.__pptTest.v33.drafts(), login: await window.__pptTest.v33.login() }
  })
}

export async function unchanged(page, before, writes) {
  expect(await snapshot(page)).toEqual(before)
  expect(writes).toEqual([])
}

export async function shot(page, name, surface) {
  const metrics = await surface.evaluate(root => {
    const visible = el => el.checkVisibility({ checkVisibilityCSS: true }) &&
      !el.matches('details:not([open]) > :not(summary)') &&
      getComputedStyle(el).clipPath === 'none'
    const background = el => {
      for (let node = el; node; node = node.parentElement) {
        const color = getComputedStyle(node).backgroundColor
        if (color !== 'rgba(0, 0, 0, 0)') return color
      }
      return 'rgb(255, 255, 255)'
    }
    const luminance = color => {
      const channels = color.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(channel => {
        const srgb = Number(channel) / 255
        return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4
      })
      return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2]
    }
    const controls = [...root.querySelectorAll('button, summary')].filter(visible)
    const text = [...root.querySelectorAll('*')].filter(el => visible(el) && !el.closest('[aria-hidden="true"]') &&
      [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()))
    return {
      controls: controls.map(el => [el.getBoundingClientRect().width, el.getBoundingClientRect().height]),
      fonts: text.map(el => {
        const style = getComputedStyle(el)
        const foreground = luminance(style.color)
        const behind = luminance(background(el))
        const ratio = (Math.max(foreground, behind) + .05) / (Math.min(foreground, behind) + .05)
        return [el.textContent.trim().slice(0, 32), parseFloat(style.fontSize), ratio]
      }),
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth, root.scrollWidth - root.clientWidth),
    }
  })
  expect(metrics.overflow).toBe(0)
  for (const [width, height] of metrics.controls) {
    expect(width).toBeGreaterThanOrEqual(44)
    expect(height).toBeGreaterThanOrEqual(44)
  }
  for (const [label, size, contrast] of metrics.fonts) {
    expect(size).toBeGreaterThanOrEqual(12)
    expect(contrast, label).toBeGreaterThanOrEqual(4.5)
  }
  const dir = process.env.PPT_V33_SCREENSHOTS
  if (!dir) return
  await mkdir(dir, { recursive: true })
  const width = page.viewportSize().width
  console.log('V33_SHOT ' + JSON.stringify({ name, width, ...metrics }))
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(dir, name + '-' + width + '.png'), animations: 'disabled' })
}
