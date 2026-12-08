import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { entryOf } from './comments-fixture.js'
import { backend } from './confirmation-fixture.js'
import { button, FIRST, NOW, passport, queue } from './passport-fixture.js'
import { saveTestPin } from './pin-fixture.js'
import { active, cardButton, now, origins, signIn } from './teacher-entry-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

test.use({ viewport: { width: 1180, height: 820 }, timezoneId: 'Asia/Taipei' })

const passportEntry = page => page.locator(`.ppt-plaza-card[data-ppt-student="${FIRST}"]`).first()
const workEntry = (page, name) => button(page.locator('.ppt-work-topbar'), name)
const failure = '第一次開啟這個視窗需要連線。連上網路後再開一次。'
const onlineFailure = '這個視窗載入失敗。請再開一次；還是打不開，請重新整理頁面。'
const siteError = page => page.getByRole('heading', { name: '呼嚕嚕小鎮遇到了問題' })
const body = page => page.locator('[role="dialog"] .ppt-dialog__body')

async function failAsset(page, chunk, extension = 'js') {
  const asset = new RegExp(`/assets/${chunk}-[\\w-]+\\.${extension}(?:\\?.*)?$`)
  const requests = []
  const abort = route => {
    requests.push(route.request().url())
    return route.abort('internetdisconnected')
  }
  await page.route(asset, abort)
  return { requests, remove: () => page.unroute(asset, abort) }
}

async function useModuleErrorWithoutUrl(page) {
  await page.addInitScript(() => {
    // 保留 Chromium 的實際資源失敗及模組快取，模擬 Safari 回報給載入器的訊息。
    window.addEventListener('vite:preloadError', ({ payload }) => {
      if (payload instanceof TypeError && payload.message.startsWith('Failed to fetch dynamically imported module: ')) {
        payload.message = 'Importing a module script failed.'
        window.__pptTestOmittedModuleUrl = true
      }
    })
  })
}

async function expectFreshModuleRequest(page, blocked, retry) {
  expect(await page.evaluate(() => window.__pptTestOmittedModuleUrl)).toBe(true)
  const original = new URL(blocked.requests[0])
  expect(original.search).toBe('')
  await blocked.remove()
  const requests = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin === original.origin && url.pathname === original.pathname) requests.push(url)
  })
  await retry()
  await expect.poll(() => requests.map(url => url.searchParams.get('ppt-retry')).filter(Boolean)).not.toEqual([])
}

async function openWork(page) {
  await page.clock.setFixedTime(new Date(NOW))
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await saveTestPin(page)
}

async function openProductionWork(page, testInfo) {
  // 測試建置的試看入口會載入小隊元件，從正式產物驗證這顆按鈕第一次開啟的行為。
  const outDir = testInfo.outputPath('dist')
  const runner = fileURLToPath(new URL('../test/build/run-revamp-build.js', import.meta.url))
  await mkdir(testInfo.outputDir, { recursive: true })
  await promisify(execFile)(process.execPath, [runner, 'production', outDir, testInfo.outputPath('modules.json')], {
    env: { ...process.env, PPT_BASE_PATH: '/' },
  })
  const { web } = origins()
  await page.route(`${web.origin}/**`, route => {
    const name = new URL(route.request().url()).pathname.slice(1) || 'index.html'
    // 網頁與後端設成同一個位址時，後端請求交給下面的受控後端處理。
    if (name.startsWith('api/')) return route.fallback()
    return route.fulfill({ path: join(outDir, name) })
  })
  await backend(page.context())
  await page.clock.setFixedTime(new Date(now))
  await page.goto('./')
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
}

// 控制離線旗標及單一檔案請求，其他資源照常載入。
const setOnline = (page, online) => page.evaluate(value => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}, online)

async function expectWorkUsable(page) {
  await expect(siteError(page)).toHaveCount(0)
  await expect(page.locator('[data-page="work"]')).toBeVisible()
  await workEntry(page, '任務總覽').click()
  await expect(page.getByRole('dialog', { name: '任務總覽' })).toBeVisible()
}

for (const [name, chunk, entry] of [
  ['護照', 'Passport', passportEntry],
  ['財富榜', 'Wealth', page => workEntry(page, '財富榜')],
  ['評語助手', 'Comments', entryOf],
]) {
  test(`${name}首次 JS 載入失敗留在視窗，關閉後工作頁可操作`, async ({ page }) => {
    const { requests } = await failAsset(page, chunk)
    await openWork(page)
    await setOnline(page, false)
    await page.evaluate(() => window.__pptTest.demoClass.createPending())
    const originalQueue = await queue(page)
    expect(originalQueue.pending).toHaveLength(1)
    const indicator = page.locator('[data-sync-kind]')
    const syncKind = await indicator.getAttribute('data-sync-kind')
    if (name === '財富榜') await revealWorkFunctions(page)
    const opener = entry(page)
    await opener.click()
    await expect(body(page).getByText(failure, { exact: true })).toBeVisible()
    expect(requests.length).toBeGreaterThan(0)
    await button(body(page), '關閉').click()
    await expect(name === '財富榜' ? workEntry(page, '更多功能') : opener).toBeFocused()
    expect(await queue(page)).toEqual(originalQueue)
    await expect(indicator).toHaveAttribute('data-sync-kind', syncKind)
    await expectWorkUsable(page)
  })
}

test('小隊管理首次 JS 載入失敗留在正式版視窗，關閉後工作頁可操作', async ({ page }, testInfo) => {
  await openProductionWork(page, testInfo)
  const { requests } = await failAsset(page, 'SquadManagement')
  await setOnline(page, false)
  await revealWorkFunctions(page)
  const opener = workEntry(page, '小隊管理')
  await opener.click()
  await expect(body(page).getByText(failure, { exact: true })).toBeVisible()
  expect(requests.length).toBeGreaterThan(0)
  await button(body(page), '關閉').click()
  await expect(workEntry(page, '更多功能')).toBeFocused()
  await expectWorkUsable(page)
})

test('護照只有 CSS 載入失敗時顯示連線提示，重開後恢復樣式', async ({ page }) => {
  const blocked = await failAsset(page, 'Passport', 'css')
  await openWork(page)
  await setOnline(page, false)
  await passportEntry(page).click()
  await expect(body(page).getByText(failure, { exact: true })).toBeVisible()
  expect(blocked.requests.length).toBeGreaterThan(0)
  await blocked.remove()
  await setOnline(page, true)
  await button(body(page), '關閉').click()
  const stylesheet = page.waitForResponse(response => /\/Passport-[\w-]+\.css(?:\?|$)/.test(response.url()) && response.ok())
  await passportEntry(page).click()
  await stylesheet
  await expect(passport(page).getByRole('tab', { name: '任務' })).toBeVisible()
})

test('護照 JS 失敗後重開會成功，載入後離線可再開', async ({ page }) => {
  const blocked = await failAsset(page, 'Passport')
  await openWork(page)
  await passportEntry(page).click()
  await expect(body(page).getByText(onlineFailure, { exact: true })).toBeVisible()
  expect(blocked.requests.length).toBeGreaterThan(0)
  await blocked.remove()
  await button(body(page), '關閉').click()
  await passportEntry(page).click()
  const tasks = passport(page).getByRole('tab', { name: '任務' })
  await expect(tasks).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(passport(page)).toHaveCount(0)
  const offline = await failAsset(page, 'Passport')
  await setOnline(page, false)
  await passportEntry(page).click()
  await expect(tasks).toBeVisible()
  expect(offline.requests).toEqual([])
})

test('護照收到不含網址的 JS 錯誤後，以同一雜湊檔的新查詢網址重試', async ({ page }) => {
  await useModuleErrorWithoutUrl(page)
  const blocked = await failAsset(page, 'Passport')
  await openWork(page)
  await passportEntry(page).click()
  await expect(body(page).getByText(onlineFailure, { exact: true })).toBeVisible()
  await button(body(page), '關閉').click()
  await expectFreshModuleRequest(page, blocked, () => passportEntry(page).click())
  await expect(passport(page).getByRole('tab', { name: '任務' })).toBeVisible()
})

test('護照的 CSS 與預載 JS 同時中斷，恢復後第一次重開成功', async ({ page }) => {
  const js = await failAsset(page, 'Passport')
  const css = await failAsset(page, 'Passport', 'css')
  await openWork(page)
  await setOnline(page, false)
  await passportEntry(page).click()
  await expect(body(page).getByText(failure, { exact: true })).toBeVisible()
  expect(js.requests.length).toBeGreaterThan(0)
  expect(css.requests.length).toBeGreaterThan(0)
  await js.remove()
  await css.remove()
  await setOnline(page, true)
  await button(body(page), '關閉').click()
  await passportEntry(page).click()
  await expect(passport(page).getByRole('tab', { name: '任務' })).toBeVisible()
})

test('首次載入 Excel 失敗沿用匯出位置的提示，工作頁仍可操作', async ({ page }) => {
  const blocked = await failAsset(page, 'exceljs(?:\\.min)?')
  await openWork(page)
  await page.evaluate(() => window.__pptTest.passport.load({ rows: [] }))
  await revealWorkFunctions(page)
  await workEntry(page, '財富榜').click()
  const dialog = page.getByRole('dialog', { name: '財富榜' })
  await setOnline(page, false)
  await button(dialog, '匯出').click()
  await expect(dialog.getByRole('alert')).toHaveText('第一次匯出需要連線。連上網路後再試一次。')
  expect(blocked.requests.length).toBeGreaterThan(0)
  await expect(button(dialog, '匯出')).toBeEnabled()
  await blocked.remove()
  await setOnline(page, true)
  const download = page.waitForEvent('download')
  await button(dialog, '匯出').click()
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/)
  await page.keyboard.press('Escape')
  await expectWorkUsable(page)
})

test('Excel 收到不含網址的 JS 錯誤後，以同一雜湊檔的新查詢網址重試', async ({ page }) => {
  await useModuleErrorWithoutUrl(page)
  const blocked = await failAsset(page, 'exceljs(?:\\.min)?')
  await openWork(page)
  await page.evaluate(() => window.__pptTest.passport.load({ rows: [] }))
  await revealWorkFunctions(page)
  await workEntry(page, '財富榜').click()
  const dialog = page.getByRole('dialog', { name: '財富榜' })
  await button(dialog, '匯出').click()
  await expect(dialog.getByRole('alert')).toHaveText('匯出失敗，請再試一次。')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    expectFreshModuleRequest(page, blocked, () => button(dialog, '匯出').click()),
  ])
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/)
})

test('延後載入的護照元件自行丟錯仍交給整站錯誤邊界', async ({ page }) => {
  await page.route(/\/assets\/Passport-[\w-]+\.js$/, route => route.fulfill({
    contentType: 'text/javascript',
    // 即使訊息像資源載入失敗，錯誤來自元件 render 時仍要交給整站。
    body: 'export default function Passport() { throw new TypeError("Importing a module script failed.") }',
  }))
  await openWork(page)
  await passportEntry(page).click()
  await expect(siteError(page)).toBeVisible()
  await expect(body(page).getByText(onlineFailure, { exact: true })).toHaveCount(0)
})
