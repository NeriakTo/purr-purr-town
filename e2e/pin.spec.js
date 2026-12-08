import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expectCheckinReturn } from './checkin-fixture.js'
import { DEMO_SCOPE, openCard, tab } from './passport-fixture.js'
import { saveTestPin } from './pin-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'
import { createPinVerifier } from '../src/revamp/pin/pin-data.js'

const prompt = page => page.getByRole('alertdialog', { name: '輸入四位數 PIN' })
const work = page => page.locator('.ppt-work-topbar')
const button = (root, name) => root.getByRole('button', { name, exact: true })

async function openSettings(page) {
  await revealWorkFunctions(page)
  await button(work(page), '村莊設定').click()
}

async function demo(page) {
  await page.goto('./?demo=1&scenario=review')
  await page.waitForFunction(() => Boolean(window.__pptTest?.mapPage))
  await page.locator('[data-page]').waitFor()
  if (await work(page).count() === 0) await page.evaluate(() => window.__pptTest.shell.navigate('work'))
}
async function setPin(page) {
  await openSettings(page)
  const form = page.getByRole('dialog', { name: '村莊設定' })
  await form.getByLabel('四位數 PIN', { exact: true }).fill('2468')
  await form.getByLabel('再輸入一次').fill('2468')
  await button(form, '儲存 PIN').click()
  await expect(form.getByText('PIN 已儲存')).toBeVisible()
  await page.keyboard.press('Escape')
}
async function digits(page, value) {
  for (const digit of value) await button(prompt(page), digit).click()
}

async function openLockedSettings(page) {
  await page.setViewportSize({ width: 1180, height: 820 })
  await demo(page)
  await setPin(page)
  await button(work(page), '已解鎖').click()
  await openSettings(page)
  await expect(button(prompt(page), '1')).toBeFocused()
}

for (const input of ['實體鍵盤', '螢幕數字鍵']) {
  test(`${input}輸錯一次後可用實體鍵盤解鎖`, async ({ page }) => {
    await openLockedSettings(page)
    if (input === '實體鍵盤') {
      for (const digit of '1357') await page.keyboard.press(digit)
    } else {
      await digits(page, '1357')
    }
    await expect(prompt(page).getByRole('status')).toHaveText('PIN 不正確，請重輸')

    for (const digit of '2468') await page.keyboard.press(digit, { delay: 250 })
    await expect(page.getByRole('tabpanel', { name: '一般設定' })).toBeVisible()
    await expect(prompt(page)).toHaveCount(0)
  })
}

test('冷卻時實體鍵盤不收數字，冷卻結束後可解鎖', async ({ page }) => {
  await page.clock.install()
  await openLockedSettings(page)
  const status = prompt(page).getByRole('status')
  for (let attempt = 0; attempt < 5; attempt++) {
    await digits(page, '1357')
    if (attempt < 4) await expect(status).toHaveText('PIN 不正確，請重輸')
  }
  await expect(status).toHaveText(/請等 [23][0-9] 秒再試/)
  for (const digit of '2468') {
    await page.keyboard.press(digit)
    await expect(prompt(page).locator('.ppt-pin-slots')).toHaveAttribute('aria-label', '已輸入 0 位')
  }
  await expect(status).toContainText('秒再試')

  await page.clock.fastForward(31_000)
  await expect(button(prompt(page), '2')).toBeEnabled()
  for (const digit of '2468') await page.keyboard.press(digit)
  await expect(page.getByRole('tabpanel', { name: '一般設定' })).toBeVisible()
  await expect(prompt(page)).toHaveCount(0)
})

test('驗證尚未完成時不收第二組實體鍵盤輸入', async ({ page }) => {
  await openLockedSettings(page)
  const verification = await page.evaluateHandle(() => {
    const subtle = crypto.subtle
    const deriveBits = subtle.deriveBits
    const pending = new Promise(resolve => {
      subtle.deriveBits = (...args) => {
        subtle.deriveBits = deriveBits
        return new Promise(release => resolve(() => release(deriveBits.apply(subtle, args))))
      }
    })
    return { pending }
  })
  for (const digit of '1357') await page.keyboard.press(digit)
  await expect(button(prompt(page), '2')).toBeDisabled()
  for (const digit of '2468') {
    await page.keyboard.press(digit)
    await expect(prompt(page).locator('.ppt-pin-slots')).toHaveAttribute('aria-label', '已輸入 4 位')
  }
  await verification.evaluate(async ({ pending }) => {
    const release = await pending
    release()
  })
  await expect(prompt(page).getByRole('status')).toHaveText('PIN 不正確，請重輸')
  await expect(prompt(page).locator('.ppt-pin-slots')).toHaveAttribute('aria-label', '已輸入 0 位')
})

test('設定 PIN 後鎖上，設定和評語要驗證，地圖仍可進入', async ({ page }) => {
  await demo(page)
  await setPin(page)
  await button(work(page), '已解鎖').click()
  await expect(button(work(page), '已鎖上')).toBeVisible()
  for (const name of ['村莊設定', '評語助手']) {
    if (name === '村莊設定') await openSettings(page)
    else await button(work(page), name).click()
    await expect(prompt(page)).toBeVisible()
    await button(prompt(page), '取消').click()
    await expect(page.getByRole('dialog', { name })).toHaveCount(0)
  }
  await button(work(page), '回到小鎮地圖').click()
  await expect(page.locator('[data-page="map"]')).toBeVisible()
})

test('冷卻跨重整保存，驗證成功後再重整仍解鎖，新開頁保留解鎖', async ({ page, context }) => {
  await page.clock.install()
  await demo(page)
  await setPin(page)
  await button(work(page), '已解鎖').click()
  await openSettings(page)
  for (let count = 0; count < 5; count++) {
    await digits(page, '1111')
    if (count < 4) await expect(prompt(page).getByRole('status')).toHaveText('PIN 不正確，請重輸')
  }
  await expect(prompt(page).getByRole('status')).toContainText('秒再試')
  await page.reload()
  await expect(prompt(page)).toBeVisible()
  await expect(button(prompt(page), '2')).toBeDisabled()
  await page.clock.fastForward(31000)
  await digits(page, '2468')
  await expect(prompt(page)).toHaveCount(0)
  await expect(page.locator('[data-page="map"]')).toBeVisible()
  await page.reload()
  await expect(page.locator('[data-page="map"]')).toBeVisible()
  await expect(prompt(page)).toHaveCount(0)
  const other = await context.newPage()
  await other.goto(page.url())
  await expect(other.locator('[data-page="map"]')).toBeVisible()
  await expect(prompt(other)).toHaveCount(0)
})

async function shot(page, name) {
  const directory = process.env.PPT_PIN_SHOTS
  if (!directory) return
  await mkdir(directory, { recursive: true })
  await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' })
}

test('鎖上時護照鍵盤不會跳過驗證，點收與復原仍可操作', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.clock.install()
  await demo(page)
  await saveTestPin(page, { beforeSave: () => shot(page, '07-第一次設定') })
  await shot(page, '01-頁首鎖上')
  await button(work(page), '已解鎖').click()
  await expect(button(work(page), '已鎖上')).toBeVisible()
  await openCard(page)
  await shot(page, '02-已鎖上')
  await page.keyboard.press('Escape')
  await openSettings(page)
  await expect(prompt(page)).toBeVisible()
  await expect(button(prompt(page), '1')).toBeFocused()
  await shot(page, '03-進設定跳PIN')
  await digits(page, '1111')
  await expect(prompt(page).getByRole('status')).toHaveText('PIN 不正確，請重輸')
  await shot(page, '04-PIN輸錯')
  for (let attempt = 1; attempt < 5; attempt++) {
    await digits(page, '1111')
    await expect(prompt(page).getByRole('status')).not.toBeEmpty()
  }
  await expect(prompt(page).getByRole('status')).toHaveText(/請等 [23][0-9] 秒再試/)
  await shot(page, '05-PIN等30秒')
  await button(prompt(page), '取消').click()
  await page.clock.fastForward(31000)
  await openCard(page)
  await tab(page, '存摺與操作').click()
  await expect(tab(page, '存摺與操作')).toHaveAttribute('aria-selected', 'true')
  for (const [start, key] of [['存摺與操作', 'ArrowRight'], ['任務', 'ArrowLeft'], ['任務', 'End']]) {
    await tab(page, start).focus()
    await page.keyboard.press(key)
    await expect(prompt(page)).toBeVisible()
    if (key === 'End') await shot(page, '06-護照編輯資料跳PIN')
    await button(prompt(page), '取消').click()
    await expect(tab(page, start)).toHaveAttribute('aria-selected', 'true')
    await tab(page, '任務').click()
  }
  await page.keyboard.press('Escape')
  const task = page.locator('.ppt-today-card').filter({ hasText: '測試作業1' }).locator('.ppt-today-card__body')
  await task.click()
  await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
  await expectCheckinReturn(page, task)
  await task.click()
  const result = page.locator('.ppt-checkin-result')
  await expect(result).toBeVisible()
  await result.getByRole('button', { name: /^展開逐筆/ }).click()
  await button(page.getByRole('dialog', { name: '點收明細', exact: true }), '復原這次點收').click()
  await expect(page.getByRole('alertdialog', { name: '復原這次點收？' })).toBeVisible()
  await expect(prompt(page)).toHaveCount(0)
})

test('跨分頁鎖上會關閉受保護視窗與護照確認框、清除未存草稿', async ({ page, context }) => {
  await demo(page)
  await setPin(page)
  const other = await context.newPage()
  const third = await context.newPage()
  for (const target of [other, third]) {
    await target.goto(page.url())
    await expect(prompt(target)).toHaveCount(0)
    await expect(target.locator('[data-page="map"]')).toBeVisible()
    await target.evaluate(() => window.__pptTest.shell.navigate('work'))
    await expect(button(work(target), '已解鎖')).toBeVisible()
  }
  await openCard(other)
  await tab(other, '編輯資料').click()
  const field = other.getByRole('textbox', { name: '村民姓名' })
  const original = await field.inputValue()
  await field.fill('測試未儲存')
  await tab(other, '任務').click()
  const discard = other.getByRole('alertdialog', { name: '捨棄未儲存的變更？' })
  await expect(discard).toBeVisible()
  await third.evaluate(async () => {
    await window.__pptTest.shell.openFunction('shop')
    await window.__pptTest.shell.openFunction('comments')
    await window.__pptTest.shell.openFunction('settings')
  })
  await button(third.getByRole('dialog', { name: '村莊設定' }), '重設 PIN').click()
  await expect(third.getByRole('alertdialog', { name: '重新登入' })).toBeVisible()

  await button(work(page), '已解鎖').click()
  await expect(discard).toHaveCount(0)
  await expect(tab(other, '任務')).toHaveAttribute('aria-selected', 'true')
  await expect(third.getByRole('alertdialog', { name: '重新登入' })).toHaveCount(0)
  const keys = await third.evaluate(() => window.__pptTest.mapPage.dialogKeys())
  expect(keys).toEqual(['function:shop'])
  await tab(other, '編輯資料').click()
  await digits(other, '2468')
  await expect(field).toHaveValue(original)
})

test('正式分支缺驗證資料擋進班，連線後在不同裝置用同一 PIN，之後離線可驗證', async ({ browser }) => {
  const verifier = await createPinVerifier('2468')
  for (const [index, destination] of ['map', 'work'].entries()) {
    const device = await browser.newContext()
    try {
      const page = await device.newPage()
      await page.setViewportSize(index ? { width: 390, height: 844 } : { width: 1180, height: 820 })
      let online = false
      await page.route('**/api/v2/auth/session', route => online ? route.fulfill({
        json: { teacher: { id: DEMO_SCOPE.accountId, name: '測試01' },
          expires_at: new Date(Date.now() + 86400000).toISOString(),
          server_time: new Date().toISOString(), pin: { status: 'set', ...verifier } },
      }) : route.abort())
      await page.goto('./')
      await page.waitForFunction(() => Boolean(window.__pptTest?.mapPage))
      await page.evaluate(async ({ accountId, destination }) => {
        await window.__pptTest.demoClass.enter()
        await window.__pptTest.passport.load({ rows: [], token: 'b'.repeat(64) })
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open('ppt-revamp')
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        await new Promise((resolve, reject) => {
          const tx = db.transaction('accountSettings', 'readwrite')
          tx.objectStore('accountSettings').delete([accountId, 'teacherPin'])
          tx.objectStore('accountSettings').put(destination, [accountId, 'entryPage'])
          tx.oncomplete = resolve
          tx.onerror = () => reject(tx.error)
        })
        db.close()
        await window.__pptTest.shell.openFunction('back-to-list')
      }, { accountId: DEMO_SCOPE.accountId, destination })
      const entering = page.evaluate(() => window.__pptTest.mapPage.enterCached())
      await expect(prompt(page).getByRole('status')).toHaveText('請先連上網路再輸入 PIN。')
      await expect(button(prompt(page), '2')).toBeDisabled()
      await expect(page.locator('[data-page="map"], [data-page="work"]')).toHaveCount(0)
      online = true
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(button(prompt(page), '2')).toBeEnabled()
      await digits(page, '2468')
      await expect(page.locator(`[data-page="${destination}"]`)).toBeVisible()
      expect(await entering).toBe(destination)
      online = false
      await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
      expect(await page.evaluate(() => window.__pptTest.mapPage.enterCached())).toBe(destination)
      await expect(prompt(page)).toHaveCount(0)
      if (destination === 'map') await page.evaluate(() => window.__pptTest.shell.navigate('work'))
      await button(work(page), '已解鎖').click()
      await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
      const offlineEntry = page.evaluate(() => window.__pptTest.mapPage.enterCached())
      await expect(button(prompt(page), '1')).toBeFocused()
      if (index === 0) {
        await shot(page, '09-進班PIN-1180')
        await page.setViewportSize({ width: 390, height: 844 })
        await shot(page, '08-進班PIN-390')
        await page.setViewportSize({ width: 1180, height: 820 })
      }
      await digits(page, '2468')
      expect(await offlineEntry).toBe(destination)
    } finally {
      await device.close()
    }
  }
})

test('忘記 PIN 先驗證密碼再顯示設定表單，重設後舊 PIN 失效', async ({ page }) => {
  await demo(page)
  await setPin(page)
  await button(work(page), '已解鎖').click()
  await openSettings(page)
  await button(prompt(page), '忘記 PIN').click()
  const login = page.getByRole('alertdialog', { name: '重新登入' })
  await login.getByLabel('帳號密碼').fill('錯誤密碼')
  await button(login, '登入').click()
  await expect(login.getByRole('status')).toHaveText('帳號密碼不正確')
  await login.getByLabel('帳號密碼').fill('demo')
  await button(login, '登入').click()
  const reset = page.getByRole('dialog', { name: '村莊設定' }).filter({ hasText: '重新設定 PIN' })
  await reset.getByLabel('四位數 PIN', { exact: true }).fill('1357')
  await reset.getByLabel('再輸入一次').fill('1357')
  await button(reset, '儲存 PIN').click()
  await expect(reset).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '村莊設定' })).toBeVisible()
  await page.keyboard.press('Escape')
  await button(work(page), '已解鎖').click()
  await openSettings(page)
  await digits(page, '2468')
  await expect(prompt(page).getByRole('status')).toHaveText('PIN 不正確，請重輸')
  await digits(page, '1357')
  await expect(prompt(page)).toHaveCount(0)
})

test('閒置保持解鎖，同帳換班直進，換帳號要求 PIN', async ({ page }) => {
  await page.clock.install()
  await page.goto('./?demo=1')
  await expect(page.locator('[data-page="map"]')).toBeVisible()
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await setPin(page)
  await page.clock.fastForward(2 * 60 * 60 * 1000)
  await expect(button(work(page), '已解鎖')).toBeVisible()

  const switching = page.evaluate(scope => window.__pptTest.mapPage.enterCached(scope),
    { ...DEMO_SCOPE, classId: 'test-pin-second' })
  expect(await switching).toBe('map')
  await expect(prompt(page)).toHaveCount(0)

  const verifier = await createPinVerifier('1357')
  const accountId = 'test-pin-account'
  await page.evaluate(async ({ accountId, previousAccountId, verifier }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('ppt-revamp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['localLogin', 'accountSettings'], 'readwrite')
      const login = tx.objectStore('localLogin')
      const read = login.openCursor()
      read.onsuccess = () => read.result.update({ ...read.result.value, accountId })
      tx.objectStore('accountSettings').put({ status: 'set', ...verifier }, [accountId, 'teacherPin'])
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    window.dispatchEvent(new CustomEvent('ppt-teacher-pin', { detail: {
      previousAccountId, accountId,
    } }))
  }, { accountId, previousAccountId: DEMO_SCOPE.accountId, verifier })
  const otherLogin = page.evaluate(scope => window.__pptTest.mapPage.enterCached(scope), { ...DEMO_SCOPE, accountId })
  await expect(prompt(page)).toBeVisible()
  await digits(page, '2468')
  await expect(prompt(page).getByRole('status')).toHaveText('PIN 不正確，請重輸')
  await digits(page, '1357')
  expect(await otherLogin).toBe('map')
})
