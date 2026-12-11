import { chromium, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { createPinVerifier, PIN_PERMISSION } from '../src/revamp/pin/pin-data.js'
import { CLASS_DATA_STORES } from '../src/revamp/storage/queue-storage.js'
import { active, archived, back, boot, button, cardButton, intercept, loginButton, photo, readLogin,
  response, signIn, storage, teacher, token, renewedToken } from './teacher-entry-fixture.js'
import { pinHeader, pinPrompt, typeTestPin } from './pin-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const headerButton = (page, name) => button(pinHeader(page), name)
const settings = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
const sync = page => settings(page).getByRole('tab', { name: '雲端同步', exact: true })

async function work(page, item = active) {
  await cardButton(page, item.value.alias ?? item.value.name).click()
  await expect(pinPrompt(page)).toHaveCount(0)
  const map = page.locator('.ppt-map-topbar')
  const enter = button(map, '進入小鎮')
  await expect(enter.or(pinHeader(page))).toBeVisible()
  if (await enter.isVisible()) await enter.click()
  await expect(pinHeader(page)).toBeVisible()
}

async function openSettings(page) {
  const menu = headerButton(page, '更多功能')
  if (await menu.isVisible()) await menu.click()
  await headerButton(page, '村莊設定').click()
}

test.use({ reducedMotion: 'reduce', hasTouch: true })

for (const width of [1180, 390]) {
  test(`${width} 正式帳密預設解鎖、同帳各班與跨頁同步，設定只按一次登出`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 })
    const verifier = await createPinVerifier('2468')
    const remote = Promise.withResolvers()
    const remoteCompleted = Promise.withResolvers()
    let signIns = 0
    const calls = await intercept(context, async ({ path, route }) => {
      if (path.endsWith('/login')) {
        await route.fulfill({ json: { ...response(teacher, signIns++ ? renewedToken : token), pin: { status: 'set', ...verifier } } })
        return true
      }
      if (!path.endsWith('/logout')) return false
      await remote.promise
      await route.fulfill({ json: { ok: true } })
      remoteCompleted.resolve()
      return true
    })
    try {
      await boot(page)
      await signIn(page)
      await work(page)
      const unlocked = headerButton(page, '已解鎖')
      const locked = headerButton(page, '已鎖上')
      await expect(unlocked).toBeVisible()
      await photo(page, `包5-PIN-解鎖-${width}`)
      const other = await context.newPage()
      await boot(other)
      await work(other, archived)
      const oldLogin = await readLogin(page)
      const oldPermission = await storage(page, 'deviceSettings', 'get', PIN_PERMISSION)
      expect(oldPermission).toMatchObject({ accountId: teacher.id, salt: verifier.salt, workspaceId: oldLogin.workspaceId })
      if (width === 390) {
        await headerButton(page, '更多功能').click()
        await expect(page.locator('.ppt-work-topbar__menu').getByRole('button', { name: '已解鎖' })).toHaveCount(0)
        await page.keyboard.press('Escape')
      }
      await unlocked.press('Space')
      await expect(locked).toBeFocused()
      await expect(headerButton(other, '已鎖上')).toBeVisible()
      await expect(pinPrompt(page)).toHaveCount(0)
      await photo(page, `包5-PIN-鎖上-${width}`)
      await locked.press('Enter')
      await expect(pinPrompt(page)).toBeVisible()
      await button(pinPrompt(page), '取消').click()
      await expect(locked).toBeFocused()
      if (width === 390) {
        const menu = headerButton(page, '更多功能')
        await openSettings(page)
        await expect(pinPrompt(page)).toBeVisible()
        await expect(menu).toHaveAttribute('aria-expanded', 'false')
        await page.keyboard.press('Escape')
        await expect(menu).toBeFocused()
        await openSettings(page)
        await typeTestPin(page, '1357')
        await expect(pinPrompt(page)).toBeVisible()
        await typeTestPin(page)
        await expect(settings(page)).toBeVisible()
        await button(settings(page), '關閉視窗').click()
        await expect(menu).toBeFocused()
        await headerButton(page, '已解鎖').tap()
        await expect(locked).toBeVisible()
      }
      await locked.click()
      await typeTestPin(page)
      await expect(unlocked).toBeFocused()
      await expect(headerButton(other, '已解鎖')).toBeVisible()
      expect((await readLogin(page)).token).toBe(oldLogin.token)
      expect(calls.filter(call => call.path.endsWith('/logout'))).toEqual([])
      if (width === 390) await revealWorkFunctions(page)
      await back(page).click()
      await work(page, archived)
      await openSettings(page)
      await expect(settings(page)).toBeVisible()
      await photo(page, `包5-設定入口-${width}`)
      if (width === 390) {
        const menu = headerButton(page, '更多功能')
        await expect(menu).toHaveAttribute('aria-expanded', 'false')
        await page.keyboard.press('Escape')
        await expect(menu).toBeFocused()
        await expect(menu).toHaveAttribute('aria-expanded', 'false')
        await photo(page, '包5-390-設定關閉回焦')
        await revealWorkFunctions(page)
        await back(page).click()
        await work(page)
        await button(page, '發布新任務').click()
        await expect(page.getByLabel('任務名稱', { exact: true })).toBeVisible()
        await photo(page, '包5-390-設定關閉後發布入口')
        await button(page, '取消').click()
        await menu.click()
        await headerButton(page, '課堂法寶').click()
        await expect(page.getByRole('dialog', { name: '課堂法寶' })).toBeVisible()
        await expect(menu).toHaveAttribute('aria-expanded', 'false')
        await page.keyboard.press('Escape')
        await expect(menu).toBeFocused()
        await revealWorkFunctions(page)
        await back(page).click()
        await work(page, archived)
        await openSettings(page)
      }
      await sync(page).click()
      const panel = settings(page).getByRole('tabpanel')
      await expect(panel.getByText(teacher.name, { exact: true })).toBeVisible()
      await photo(page, `包5-正式雲端同步-${width}`)
      await button(panel, '登出').press(width === 390 ? 'Space' : 'Enter')
      await expect(loginButton(page)).toBeVisible()
      await expect(page.getByLabel('老師名稱', { exact: true })).toBeFocused()
      await expect(loginButton(other)).toBeVisible()
      expect(await readLogin(page)).toBeUndefined()
      expect(await storage(page, 'deviceSettings', 'get', PIN_PERMISSION)).toBeUndefined()
      await expect.poll(() => calls.filter(call => call.path.endsWith('/logout'))).toEqual([
        { path: '/api/v2/auth/logout', auth: token, body: {} },
      ])
      await photo(page, `包5-正式登出-${width}`)
      await page.reload()
      await expect(loginButton(page)).toBeVisible()
      for (const name of CLASS_DATA_STORES) expect(await storage(page, name, 'getAll')).toEqual([])
      expect(await storage(page, 'accountSettings', 'get', [teacher.id, 'teacherPin'])).toMatchObject(verifier)
      await signIn(page)
      await work(page)
      const current = await readLogin(page)
      expect(current.token).toBe(renewedToken)
      const permission = await storage(page, 'deviceSettings', 'get', PIN_PERMISSION)
      expect(permission).toMatchObject({ accountId: teacher.id, salt: verifier.salt, workspaceId: current.workspaceId })
      expect(permission.epoch).not.toBe(oldPermission.epoch)
      remote.resolve()
      await remoteCompleted.promise
      await expect(unlocked).toBeVisible()
      expect(await readLogin(page)).toEqual(current)
    } finally {
      remote.resolve()
    }
  })
}

for (const [width, pending] of [[1180, false], [1180, true], [390, false], [390, true]]) {
  test(`${width} 示範冷開今日作業（${pending ? '有待送' : '零筆'}），登出後重整留登入`, async ({ page, context }) => {
    const calls = await intercept(context)
    await page.setViewportSize({ width, height: 844 })
    await boot(page, '?demo=1')
    await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
    await expect(page.locator('.ppt-today__list .ppt-today-card__name')).toHaveText(['國語習作 第 3 課', '數學習作 p.12'])
    let original = []
    if (pending) {
      await startDemoStudent(page)
      await page.getByRole('radio', { name: '準時', exact: true }).check()
      await page.locator('.ppt-student-mode [data-seat="1"]').click()
      await expect(page.locator('.ppt-student-mode__send')).toHaveText('還沒送出 1 位')
      original = await storage(page, 'queuedOps', 'getAll')
      expect(original).toHaveLength(1)
      expect(original[0].type).toBe('submission.set_status')
      await button(page, '退出').click()
      const exit = page.getByRole('alertdialog', { name: '退出學生點收', exact: true })
      await exit.getByLabel('老師密碼（4 位數）', { exact: true }).fill('2468')
      await button(exit, '確認').click()
      await expect(pinHeader(page)).toBeVisible()
    }
    await openSettings(page)
    await sync(page).click()
    await photo(page, `包5-示範雲端同步-${width}-${pending ? '保留' : '清除'}`)
    await button(settings(page), '登出').click()
    await expect(loginButton(page)).toBeVisible()
    await photo(page, `包5-示範登出-${width}-${pending ? '保留' : '清除'}`)
    await page.reload()
    await expect(loginButton(page)).toBeVisible()
    expect(await storage(page, 'queuedOps', 'getAll')).toEqual(original)
    if (!pending) {
      for (const name of CLASS_DATA_STORES) expect(await storage(page, name, 'getAll')).toEqual([])
    }
    await page.goto('./?demo=1')
    if (pending) {
      await expect(pinPrompt(page)).toBeVisible()
      await typeTestPin(page)
    }
    await expect(page.locator('.ppt-map-topbar')).toBeVisible()
    expect(await storage(page, 'queuedOps', 'getAll')).toEqual(original)
    expect(calls).toEqual([])
  })
}

test('同一瀏覽器設定檔關閉重開，解鎖和鎖上都能持久', async () => {
  const profile = await mkdtemp(join(process.cwd(), '.nx-out', '包5-瀏覽器-'))
  const verifier = await createPinVerifier('2468')
  let context
  try {
    for (const stage of ['登入', '重開解鎖', '重開鎖上']) {
      context = await chromium.launchPersistentContext(profile, { viewport: { width: 1180, height: 844 } })
      const calls = await intercept(context, async ({ path, route }) => {
        if (!path.endsWith('/login')) return false
        await route.fulfill({ json: { ...response(), pin: { status: 'set', ...verifier } } })
        return true
      })
      const [page] = context.pages()
      await boot(page)
      if (stage === '登入') await signIn(page)
      if (stage === '重開鎖上') {
        await cardButton(page, active.value.alias).click()
        await expect(pinPrompt(page)).toBeVisible()
        await typeTestPin(page)
        await expect(page.locator('.ppt-map-topbar')).toBeVisible()
      } else {
        await work(page)
        await expect(headerButton(page, '已解鎖')).toBeVisible()
        if (stage === '重開解鎖') {
          await photo(page, '包5-PIN-關閉瀏覽器再開')
          await headerButton(page, '已解鎖').click()
          await expect(headerButton(page, '已鎖上')).toBeVisible()
        }
      }
      expect(calls.filter(call => call.path.endsWith('/login'))).toHaveLength(stage === '登入' ? 1 : 0)
      await context.close()
      context = null
    }
  } finally {
    await context?.close()
    await rm(profile, { recursive: true, force: true })
  }
})

test('離線登出交易回滾，原分頁可重試並回登入', async ({ page, context }) => {
  const calls = await intercept(context)
  await boot(page)
  await signIn(page)
  await work(page)
  await openSettings(page)
  await sync(page).click()
  const original = await readLogin(page)
  const before = await storage(page, 'classState', 'getAll')
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, ...options) {
      const tx = transaction.call(this, stores, mode, ...options)
      if (mode === 'readwrite' && Array.isArray(stores) && stores.includes('deviceSettings') && stores.includes('checkInHistory')) {
        IDBDatabase.prototype.transaction = transaction
        const objectStore = tx.objectStore.bind(tx)
        tx.objectStore = name => {
          const store = objectStore(name)
          if (name === 'localLogin') {
            const remove = store.delete.bind(store)
            store.delete = key => {
              const result = remove(key)
              result.addEventListener('success', () => tx.abort(), { once: true })
              return result
            }
          }
          return store
        }
      }
      return tx
    }
  })
  await context.setOffline(true)
  await button(settings(page), '登出').click()
  await expect(settings(page).getByRole('alert')).toHaveText('這台裝置未完成登出，請再試一次')
  expect(await readLogin(page)).toEqual(original)
  expect(await storage(page, 'classState', 'getAll')).toEqual(before)
  expect(calls.filter(call => call.path.endsWith('/logout'))).toEqual([])
  await button(settings(page), '登出').click()
  await expect(loginButton(page)).toBeVisible()
  expect(await readLogin(page)).toBeUndefined()
  await context.setOffline(false)
  await page.reload()
  await expect(loginButton(page)).toBeVisible()
  expect(await storage(page, 'classState', 'getAll')).toEqual([])
})

async function startDemoStudent(page) {
  const entry = headerButton(page, '學生點收')
  if (!await entry.isVisible()) await headerButton(page, '更多功能').click()
  await entry.click()
  const setup = page.getByRole('alertdialog', { name: '先設一組老師密碼', exact: true })
  await setup.getByLabel('老師密碼', { exact: true }).fill('2468')
  await setup.getByLabel('再輸入一次', { exact: true }).fill('2468')
  await button(setup, '設好並進入').click()
  await page.getByRole('radio', { name: '數學習作 p.12', exact: true }).check()
}

function delayDataChanged() {
  const listen = BroadcastChannel.prototype.addEventListener
  BroadcastChannel.prototype.addEventListener = function (type, handler, options) {
    if (this.name !== 'ppt-revamp-data-changed' || type !== 'message') return listen.call(this, type, handler, options)
    return listen.call(this, type, event => {
      if (!window.holdPackFiveNotifications) handler(event)
    }, options)
  }
}

for (const responseLost of [false, true]) {
  test(`兩個設定視窗同時登出，${responseLost ? '回應遺失' : '舊權杖到期'}都只通知一次`, async ({ page, context }) => {
    const calls = await intercept(context, async ({ path, route }) => {
      if (!path.endsWith('/logout')) return false
      if (responseLost) await route.abort('connectionreset')
      else await route.fulfill({ status: 401, json: { error: { code: 'AUTH_EXPIRED' } } })
      return true
    })
    await context.addInitScript(delayDataChanged)
    await boot(page)
    await signIn(page)
    await work(page)
    const other = await context.newPage()
    await boot(other)
    await work(other)
    for (const tab of [page, other]) {
      await tab.evaluate(() => { window.holdPackFiveNotifications = true })
      await openSettings(tab)
      await sync(tab).click()
    }
    const requests = () => calls.filter(call => call.path.endsWith('/logout'))
    expect(requests()).toEqual([])
    const buttons = [page, other].map(tab => button(settings(tab), '登出'))
    await Promise.all(buttons.map(target => expect(target).toBeVisible()))
    // 兩頁同時啟動正式按鈕，避開 Playwright 逐頁捲動與等候動畫造成的先後差。
    await Promise.all(buttons.map(target => target.dispatchEvent('click')))
    for (const tab of [page, other]) {
      await expect(loginButton(tab)).toBeVisible()
      expect(await readLogin(tab)).toBeUndefined()
      await tab.reload()
      await expect(loginButton(tab)).toBeVisible()
    }
    await expect.poll(requests).toEqual([{ path: '/api/v2/auth/logout', auth: token, body: {} }])
  })
}

for (const writeFirst of [true, false]) {
  test(`另一頁學生 OP-14 ${writeFirst ? '先提交保留原操作' : '晚提交不得補寫操作與模式'}`, async ({ page, context }) => {
    const calls = await intercept(context)
    await context.addInitScript(delayDataChanged)
    const student = await context.newPage()
    for (const tab of [page, student]) {
      await tab.setViewportSize({ width: 1180, height: 844 })
      await boot(tab, '?demo=1')
      await button(tab.locator('.ppt-map-topbar'), '進入小鎮').click()
      await tab.evaluate(() => { window.holdPackFiveNotifications = true })
    }
    await openSettings(page)
    await sync(page).click()
    await startDemoStudent(student)
    await expect(student.getByRole('heading', { name: '學生點收' })).toBeVisible()
    await expect(button(student, '村莊設定')).toHaveCount(0)
    const seat = student.locator('.ppt-student-mode [data-seat="1"]')
    let original = []
    if (writeFirst) {
      await student.getByRole('radio', { name: '缺交', exact: true }).check()
      await seat.click()
      await expect.poll(async () => (await storage(student, 'queuedOps', 'getAll')).length).toBe(1)
      await student.getByRole('radio', { name: '遲交', exact: true }).check()
      await seat.click()
      await expect.poll(async () => (await storage(student, 'queuedOps', 'getAll')).length).toBe(2)
      await expect(student.locator('.ppt-student-mode__send')).toHaveText('還沒送出 1 位')
      original = (await storage(student, 'queuedOps', 'getAll')).toSorted((a, b) => a.client_seq - b.client_seq)
      expect(original.map(operation => operation.type)).toEqual(['submission.set_status', 'submission.set_status'])
      expect(original[1].expect.after_op).toBe(original[0].op_id)
    }
    await student.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await button(settings(page), '登出').click()
    await expect(loginButton(page)).toBeVisible()
    if (!writeFirst) {
      await student.getByRole('radio', { name: '準時', exact: true }).check()
      await seat.click()
    }
    await student.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(loginButton(student)).toBeVisible()
    expect(await readLogin(student)).toBeUndefined()
    expect(await storage(student, 'deviceSettings', 'get', 'studentCheckinMode')).toBeUndefined()
    expect((await storage(student, 'queuedOps', 'getAll')).toSorted((a, b) => a.client_seq - b.client_seq)).toEqual(original)
    expect(calls).toEqual([])
  })
}


for (const width of [390, 1180]) {
  test(`${width} 學生點收確認框取消後回焦到原入口`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 })
    const verifier = await createPinVerifier('2468')
    await intercept(context, async ({ path, route }) => {
      if (!path.endsWith('/login')) return false
      await route.fulfill({ json: { ...response(), pin: { status: 'set', ...verifier } } })
      return true
    })
    await boot(page)
    await signIn(page)
    await work(page)
    const menu = headerButton(page, '更多功能')
    const student = headerButton(page, '學生點收')
    if (width === 390) await menu.click()
    await student.click()
    const dialog = page.getByRole('alertdialog', { name: '進入學生點收？', exact: true })
    await expect(dialog).toBeVisible()
    if (width === 390) await expect(menu).toHaveAttribute('aria-expanded', 'false')
    await button(dialog, '取消').click()
    await expect(width === 390 ? menu : student).toBeFocused()
  })
}
