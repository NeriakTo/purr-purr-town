import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { readSecret } from './secrets.js'
import { runSmoke } from './smoke.js'

const READY = '.ppt-app[data-app-status="ready"]'
const DEEP = '/preview/example/deep/?demo=1'
const CLASSES = '/api/v2/read/classes'
const STATE = '/api/v2/read/state'
const LOGIN = '/api/v2/auth/login'
const LOGOUT = '/api/v2/auth/logout'
const WRONG_ORIGIN = 'https://wrong-origin.example'

function localOrigin(value) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(value ?? '') || URL.parse(value)?.origin !== value) {
    throw new Error('驗收來源須為有明確埠號的 http://127.0.0.1')
  }
  return value
}

async function observeBrowser(browser, origin, work, { failApi = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1180, height: 900 } })
  const foreign = []
  const api = []
  const assets = new Set()
  const badAssets = []
  const pageErrors = []
  let cspViolations = 0
  await context.exposeBinding('recordAcceptanceCspViolation', () => { cspViolations++ })
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', () => { void globalThis.recordAcceptanceCspViolation() })
  })
  const isForeign = url => ['http:', 'https:'].includes(url.protocol) && url.origin !== origin
  context.on('request', request => {
    const url = new URL(request.url())
    if (isForeign(url)) foreign.push(url.origin)
  })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (isForeign(url)) return route.abort()
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      api.push(url.pathname)
      if (failApi) return route.abort('failed')
    }
    return route.continue()
  })
  context.on('response', response => {
    if (!new URL(response.url()).pathname.startsWith('/assets/')) return
    if (!response.ok()) badAssets.push(response.status())
    else assets.add((response.headers()['content-type'] ?? '').split(';')[0])
  })
  context.on('requestfailed', request => {
    if (new URL(request.url()).pathname.startsWith('/assets/')) badAssets.push('requestfailed')
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', () => pageErrors.push('pageerror'))
  try {
    await work(page, { api, assets })
    assert.equal(cspViolations, 0, '瀏覽器 CSP 阻擋數')
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(badAssets, [])
    assert.equal(foreign.length, 0, '異源 HTTP(S) 請求數')
    assert(api.every(path => path.startsWith('/api/v2/')), '所有 API 請求均須屬於 /api/v2/')
    console.log(JSON.stringify({ pageErrors: pageErrors.length, foreign: foreign.length, api: [...new Set(api)] }))
  } finally {
    await context.close()
  }
}

function assertShell(response) {
  assert.equal(response?.status(), 200)
  const headers = response.headers()
  assert.equal(headers['x-robots-tag'], 'noindex, nofollow')
  assert.equal(headers['cache-control'], 'no-store')
  assert(headers['content-security-policy']?.split(';').map(item => item.trim()).includes("connect-src 'self'"),
    '網頁 CSP 須含 connect-src 自身來源')
}

async function verifyWeb(browser, origin) {
  await observeBrowser(browser, origin, async (page, { api, assets }) => {
    assertShell(await page.goto(origin + '/?demo=1'))
    const map = page.locator('[data-page="map"]')
    const work = page.locator('[data-page="work"]')
    await map.waitFor()
    await page.locator('.ppt-class-name').filter({ hasText: /^測試班$/ }).waitFor()
    await page.locator('.ppt-map-topbar').getByRole('button', { name: '進入小鎮' }).click()
    await work.waitFor()
    assert.equal(await work.locator('[data-ppt-work-col]').count(), 3)
    await work.getByText('測試01', { exact: true }).first().waitFor()
    for (const code of ['tasks', 'settings']) {
      await page.locator('.ppt-work-topbar__nav').locator('[data-ppt-function="' + code + '"]').click()
      await page.getByRole('dialog').waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
    }
    await page.getByRole('button', { name: '地圖', exact: true }).click()
    await map.waitFor()
    assertShell(await page.goto(origin + DEEP))
    await map.waitFor()
    assertShell(await page.reload())
    await map.waitFor()
    assert(assets.has('text/css') && [...assets].some(type => type.includes('javascript'))
      && [...assets].some(type => type.startsWith('image/')), 'JS、CSS、圖片均須成功載入')
    assert.deepEqual(api, [], '本機假資料動線不應請求 API')
  })
}

async function httpSend(origin, method, path, { headers, body } = {}) {
  const response = await fetch(origin + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(45_000),
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
  return { status: response.status, json }
}

async function browserSend(page, origin, method, path, { headers, body }) {
  const result = await page.evaluate(async ({ path, method, headers, body }) => {
    const response = await fetch(path, {
      method, redirect: 'error', signal: AbortSignal.timeout(45_000),
      headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, url: response.url, json: await response.json() }
  }, { method, path, headers, body })
  assert.equal(result.url, origin + path)
  return result
}

async function verifyMarker(send, marker, headers) {
  const list = await send('POST', CLASSES, { headers })
  assert.equal(list.status, 200)
  assert(list.json?.classes.some(item => item.class_id === marker.classId && item.value.name === marker.className),
    '列班須含該次建立的唯一假班')
  const state = await send('POST', STATE, { headers, body: { class_id: marker.classId } })
  assert.equal(state.status, 200)
  assert(state.json?.rows.some(row => row.entity === 'student' && row.key.student_id === marker.studentId
    && row.value.name === '測試甲'), '讀班須含該次建立的假學生')
}

async function verifyApi(browser, origin, { name, passcode }, markerPath) {
  const rejected = await httpSend(origin, 'POST', LOGIN, { headers: { origin: WRONG_ORIGIN }, body: {} })
  assert.equal(rejected.status, 403)
  assert.equal(rejected.json?.error?.code, 'ORIGIN_FORBIDDEN')
  console.log('錯誤 Origin 403')

  let marker
  await observeBrowser(browser, origin, async page => {
    assertShell(await page.goto(origin + '/'))
    await page.locator(READY).waitFor()
    assert.equal(await page.locator('[data-page]').count(), 0)
    const send = (...args) => browserSend(page, origin, ...args)
    await runSmoke({
      name, passcode,
      async send(method, path, options) {
        const create = path === '/api/v2/ops' && options.body?.ops?.find(op => op.type === 'class.create')
        if (create) {
          const { class_id: classId, name: className, student_ids: [studentId] } = create.payload
          marker = { classId, className, studentId }
        }
        const result = await send(method, path, options)
        if (path === STATE) await verifyMarker(send, marker, options.headers)
        return result
      },
    })
  })
  await writeFile(markerPath, JSON.stringify(marker) + '\n', { flag: 'wx' })
  console.log('瀏覽器同源 ' + origin + '，假班 ' + marker.classId + '，假學生 ' + marker.studentId)
}

async function verifyOffline(browser, origin) {
  await observeBrowser(browser, origin, async (page, { api }) => {
    assertShell(await page.goto(origin + '/'))
    await page.locator(READY).waitFor()
    const scope = { accountId: randomUUID(), classId: randomUUID() }
    // 使用只存在於該 context 的合規格式假權杖，讓實際打包的同步程式開始直連。
    await page.evaluate(({ accountId }) => new Promise((resolve, reject) => {
      const open = indexedDB.open('ppt-revamp')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const transaction = db.transaction('localLogin', 'readwrite')
        transaction.oncomplete = () => { db.close(); resolve() }
        transaction.onabort = () => { db.close(); reject(transaction.error) }
        const now = Date.now()
        transaction.objectStore('localLogin').put({
          accountId, teacherName: '斷線測試', token: '1'.repeat(64),
          expiresAt: new Date(now + 3_600_000).toISOString(),
          loginVia: 'direct', firstRelayedAt: null, requiresLogin: false, loggedInAt: now,
        }, 'current')
      }
    }), scope)
    assertShell(await page.reload())
    await page.locator(READY).waitFor()
    await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), scope)
    await page.locator('.ppt-map-topbar [data-sync-kind="offline"]').waitFor()
    assert(api.includes(STATE), '必須觀察到新版直連讀取，才可判斷直連失敗')
  }, { failApi: true })
}

async function verifyRollback(origin, { name, passcode }, markerPath) {
  const send = (...args) => httpSend(origin, ...args)
  for (const path of ['/', '/api/v1/', '/version.json']) assert.equal((await send('GET', path)).status, 404)
  const marker = JSON.parse(await readFile(markerPath, 'utf8'))
  const login = await send('POST', LOGIN, { body: { name, passcode } })
  assert.equal(login.status, 200)
  assert(/^[0-9a-f]{64}$/.test(login.json?.token ?? ''), '回退後須能登入')
  const headers = { authorization: 'Bearer ' + login.json.token }
  try {
    await verifyMarker(send, marker, headers)
  } finally {
    assert.equal((await send('POST', LOGOUT, { headers })).status, 200)
  }
  await runSmoke({ send, name, passcode })
  console.log('回退後仍可讀原假班 ' + marker.classId)
}

async function main() {
  const [mode, url, marker] = process.argv.slice(2)
  if (!['web', 'api', 'rollback'].includes(mode) || (mode !== 'web' && !marker)) {
    throw new Error('用法：node server/test-env/web-acceptance.js <web|api|rollback> <loopback origin> [假班紀錄路徑]')
  }
  const origin = localOrigin(url)
  const auth = mode === 'web' ? null : {
    name: process.env.PPT_SMOKE_TEACHER_NAME ?? 'demo-teacher',
    passcode: await readSecret('PPT_SMOKE_PASSWORD_FILE'),
  }
  if (mode === 'rollback') return verifyRollback(origin, auth, marker)
  // 直接使用 Chromium context，不產出含密碼或權杖的 trace、HAR 或請求本文。
  const browser = await chromium.launch()
  try {
    if (mode === 'api') return await verifyApi(browser, origin, auth, marker)
    await verifyWeb(browser, origin)
    await verifyOffline(browser, origin)
  } finally {
    await browser.close()
  }
}

try {
  await main()
} catch (error) {
  // Playwright 的例外可能含請求參數，因此不輸出完整堆疊或本文。
  console.error(error instanceof assert.AssertionError ? error.message.split('\n')[0] : '驗收未通過：' + error.name)
  process.exitCode = 1
}
