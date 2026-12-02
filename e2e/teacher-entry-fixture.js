import { expect } from '@playwright/test'
import { join } from 'node:path'
import process from 'node:process'

const date = '2026-12-02T00:00:00.000Z'
export const now = Date.parse(date)
export const teacher = { id: 'test-account-01', name: '測試01' }
export const secondTeacher = { id: 'test-account-02', name: '測試02' }
export const token = 'a'.repeat(64)
export const renewedToken = 'b'.repeat(64)
export const secondToken = 'c'.repeat(64)
const marker = 'd'.repeat(64)
export const button = (root, name) => root.getByRole('button', { name, exact: true })
export const loginButton = page => button(page, '登入')
export const back = page => button(page, '返回列表')
export const relogin = page => button(page, '重新登入')
export const dialog = page => page.getByRole('alertdialog', { name: '重新登入' })
export const password = root => root.getByLabel('密碼', { exact: true })
export const active = {
  class_id: 'test-class-01', class_seq: 1, rev: 1, last_export_at: null,
  value: { name: '測試班01', alias: '測試別名01'.repeat(6), teacher_name: teacher.name, school_year: '115', status: 'active' },
}
export const archived = {
  class_id: 'test-class-02', class_seq: 1, rev: 1, last_export_at: null,
  value: { name: '測試班02', status: 'archived' },
}
export const otherClass = {
  class_id: 'test-class-03', class_seq: 1, rev: 1, last_export_at: null,
  value: { name: '測試班03', status: 'active' },
}

export function origins() {
  const web = new URL('http://127.0.0.1:' + process.env.PPT_E2E_WEB_PORT)
  const api = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(web.hostname).toBe('127.0.0.1')
  expect(api.hostname).toBe('127.0.0.1')
  return { web, api }
}

export const response = (who = teacher, key = token) => ({
  teacher: who, token: key, device_marker: marker, pin: { status: 'unset' },
  expires_at: new Date(now + 86_400_000).toISOString(), server_time: date,
})
export const denied = (route, status, code, fields) => route.fulfill({ status, json: { error: { code, ...fields } } })

export async function intercept(context, handler, { classes = [archived, active] } = {}) {
  const { api, web } = origins()
  const requests = []
  await context.route(api.origin + '/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (api.origin === web.origin && !path.startsWith('/api/v2/')) return route.fallback()
    const auth = request.headers().authorization?.slice('Bearer '.length)
    const body = request.postDataJSON()
    requests.push({ path, auth, body })
    if (await handler?.({ route, path, auth, body })) return
    if (path === '/api/v2/auth/login') return route.fulfill({ json: response() })
    if (path === '/api/v2/read/classes') return route.fulfill({ json: {
      classes: auth === secondToken ? [otherClass] : classes,
    } })
    if (path === '/api/v2/auth/session') return denied(route, 401, 'AUTH_EXPIRED')
    if (path === '/api/v2/auth/pin') return route.fulfill({ json: { pin: { status: 'set', ...body } } })
    if (/\/read\/(state|changes)$/.test(path)) {
      const item = [...classes, otherClass].find(row => row.class_id === body.class_id)
      const full = path.endsWith('/state')
      return route.fulfill({ json: {
        class_seq: 1, rows: [{ entity: 'class', rev: 1, key: { class_id: item.class_id }, value: item.value }],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, transactions: [], operations: [] }),
      } })
    }
    return route.abort()
  })
  return requests
}

export async function boot(page, search = '') {
  const { web } = origins()
  await page.clock.setFixedTime(new Date(date))
  await page.goto(web.origin + '/' + search)
  await expect(page.locator('.ppt-app')).toHaveAttribute('data-app-status', 'ready')
}

export async function signIn(page) {
  await page.getByLabel('老師名稱', { exact: true }).fill(teacher.name)
  await password(page).fill('測試01')
  await loginButton(page).click()
}

export const cardButton = (page, name) =>
  page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
    .getByRole('button', { name: '進入村莊', exact: true })

export async function photo(page, name) {
  const dir = process.env.PPT_TEACHER_ENTRY_SHOTS
  if (dir) await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
}

export function storage(page, store, action, key, value) {
  return page.evaluate(({ store, action, key, value }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('ppt-revamp')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction(store, action.startsWith('get') ? 'readonly' : 'readwrite')
      const table = tx.objectStore(store)
      const result = action === 'put' ? table.put(value, key) : table[action](key)
      tx.oncomplete = () => { db.close(); resolve(result.result) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }), { store, action, key, value })
}

export const readLogin = page => storage(page, 'localLogin', 'get', 'current')

export async function changeLogin(page, record, local = true) {
  await storage(page, 'localLogin', record ? 'put' : 'delete', 'current', record)
  if (local) return page.evaluate(() => window.__pptTest.v33.refresh())
  await page.evaluate(() => {
    const channel = new BroadcastChannel('ppt-revamp-data-changed')
    channel.postMessage(null)
    channel.close()
  })
}
