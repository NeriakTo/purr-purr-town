import { expect, test } from '@playwright/test'
import { pinPrompt, saveTestPin, typeTestPin } from './pin-fixture.js'
import {
  active, archived, back, boot, button, cardButton, changeLogin, denied, dialog, intercept, loginButton, now,
  otherClass, password, photo, readLogin, relogin, renewedToken, response, secondTeacher, secondToken, signIn, storage, teacher, token,
} from './teacher-entry-fixture.js'

test.use({ reducedMotion: 'reduce' })

for (const width of [1180, 390]) {
  test(`${width} 正式根重整仍待登入，登入後依清單選班及返回`, async ({ page }) => {
    const calls = await intercept(page.context())
    await page.setViewportSize({ width, height: 844 })
    await boot(page)
    await expect(loginButton(page)).toBeVisible()
    await page.reload()
    await expect(loginButton(page)).toBeVisible()
    await expect(page.locator('[data-page]')).toHaveCount(0)
    await expect(button(page, '進入村莊')).toHaveCount(0)
    expect(calls).toEqual([])
    await storage(page, 'classState', 'put', undefined, {
      accountId: teacher.id, classId: archived.class_id, notCreated: true, seenSeq: 0, appliedSeq: 0,
    })
    await signIn(page)
    const cards = page.getByRole('article')
    await expect(cards.getByRole('heading')).toHaveText([active.value.alias, archived.value.name])
    await expect(page.getByText('已登入：測試01')).toBeVisible()
    await expect(cards.first().getByText('115學年')).toBeVisible()
    await expect(cards.first().getByText('村長 測試01')).toBeVisible()
    await expect(cards.last().getByText('已封存')).toBeVisible()
    await expect(cards.last()).not.toContainText(/學年|村長|村民|最後活動/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(calls.map(call => call.path)).toEqual(['/api/v2/auth/login', '/api/v2/read/classes'])
    expect(calls[1].auth).toBe(token)
    await photo(page, '選班-' + width)
    await cardButton(page, active.value.alias).click()
    await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
    await expect(page.locator('.ppt-class-name')).toHaveText(active.value.name)
    await back(page).click()
    await cardButton(page, archived.value.name).click()
    await expect(page.locator('.ppt-class-name')).toHaveText(archived.value.name)
  })
}

test('登入只送一筆，等待不顯示排隊，錯誤分類後可重試', async ({ page }) => {
  const waiting = Promise.withResolvers()
  const replies = [
    async route => { await waiting.promise; await denied(route, 429, 'RATE_LIMITED', { retry_after: 1, reason: 'bucket_busy' }) },
    route => denied(route, 429, 'RATE_LIMITED', { retry_after: 1 }),
    route => denied(route, 401, 'LOGIN_FAILED'),
    route => route.fulfill({ json: { teacher } }),
    route => route.abort(),
    route => route.fulfill({ json: response() }),
  ]
  const calls = await intercept(page.context(), async ({ route, path }) => {
    if (!path.endsWith('/login')) return false
    await replies.shift()(route)
    return true
  })
  await boot(page)
  await loginButton(page).click()
  await expect(page.getByRole('alert')).toHaveText('請確認老師名稱和密碼後再試')
  expect(calls).toEqual([])
  await signIn(page)
  try {
    await expect(button(page, '登入中')).toBeDisabled()
    await password(page).press('Enter')
    await expect.poll(() => calls.length).toBe(1)
    await expect(page.getByText(/排隊|隊伍/)).toHaveCount(0)
  } finally {
    waiting.resolve()
  }
  for (const message of [
    '有人正在嘗試這個帳號的密碼。請先用登入過的裝置。這台電腦一定要登入時，請通知維護者',
    '目前登入的請求很多，請過幾秒再試。登入過的裝置不受影響',
    '老師名稱或密碼不正確', '目前無法登入，請再試一次', '目前連不上，請確認網路後再試',
  ]) {
    await expect(page.getByRole('alert')).toHaveText(message)
    await loginButton(page).click()
  }
  await expect(cardButton(page, active.value.alias)).toBeVisible()
  expect(calls.filter(call => call.path.endsWith('/login'))).toHaveLength(6)
})

test('空清單、讀取失敗、離線快取與復線失權各自呈現', async ({ page }) => {
  let classes = [active, archived]
  let failed = true
  let reachable = true
  await intercept(page.context(), async ({ route, path }) => {
    if (!path.endsWith('/classes')) return false
    if (!reachable) await route.abort()
    else if (failed) await denied(route, 503, 'SERVER_BUSY')
    else await route.fulfill({ json: { classes } })
    return true
  })
  await boot(page)
  await signIn(page)
  await expect(page.getByText('無法取得村莊清單，請再試一次')).toBeVisible()
  await expect(page.getByText('還沒有村莊')).toHaveCount(0)
  failed = false
  await button(page, '重試').click()
  await cardButton(page, active.value.alias).click()
  await expect(page.locator('.ppt-class-name')).toHaveText(active.value.name)
  await back(page).click()
  await expect(cardButton(page, active.value.alias)).toBeVisible()
  reachable = false
  await page.reload()
  await expect(page.getByText('這台裝置存過的班')).toBeVisible()
  await expect(cardButton(page, active.value.alias)).toBeVisible()
  await expect(cardButton(page, archived.value.name)).toHaveCount(0)
  classes = []
  reachable = true
  await page.context().setOffline(true)
  await page.context().setOffline(false)
  await expect(page.getByText('還沒有村莊')).toBeVisible()
  reachable = false
  await page.reload()
  await expect(page.getByText('這台裝置沒有存過的班', { exact: true })).toBeVisible()
  await expect(button(page, '＋ 建立新村莊')).toBeEnabled()
  await expect(button(page, '進入村莊')).toHaveCount(0)
})

test('清單晚到時不混用兩帳號及前一會話的快取', async ({ page }) => {
  const waiting = Promise.withResolvers()
  const calls = await intercept(page.context(), async ({ route, path, auth }) => {
    if (!path.endsWith('/classes') || auth !== token) return false
    await waiting.promise
    await route.fulfill({ json: { classes: [active] } })
    return true
  })
  await boot(page)
  await signIn(page)
  try {
    await expect.poll(() => calls.filter(call => call.path.endsWith('/classes')).length).toBe(1)
    const first = await readLogin(page)
    await changeLogin(page, { ...first, accountId: secondTeacher.id, teacherName: secondTeacher.name, token: secondToken })
    await expect(cardButton(page, otherClass.value.name)).toBeVisible()
  } finally {
    waiting.resolve()
  }
  await expect(cardButton(page, active.value.alias)).toHaveCount(0)
  await page.context().setOffline(true)
  await expect(page.getByText('這台裝置沒有存過的班', { exact: true })).toBeVisible()
  await expect(button(page, '＋ 建立新村莊')).toBeEnabled()
})

test('到期的同帳號小框可取消、驗錯密碼、接回原頁及回焦', async ({ page }) => {
  let reply
  const receipt = Promise.withResolvers()
  const opId = '00000000-0000-4000-8000-000000000001'
  const calls = await intercept(page.context(), async ({ route, path }) => {
    if (path.endsWith('/ops')) {
      await receipt.promise
      await route.fulfill({ json: { class_seq: 2, server_time: new Date(now).toISOString(), receipts: [{
        op_id: opId, replayed: false, status: 'committed', code: 'OK', warnings: [], changes: [],
        result: { noop: true, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: 2, committed_at: new Date(now).toISOString(),
      }] } })
      return true
    }
    if (!path.endsWith('/login') || !reply) return false
    if (reply === 'wrong') await denied(route, 401, 'LOGIN_FAILED')
    else await route.fulfill({ json: reply === 'other' ? response(secondTeacher, secondToken) : response(teacher, renewedToken) })
    return true
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  const entered = await readLogin(page)
  await changeLogin(page, { ...entered, requiresLogin: true })
  await storage(page, 'queuedOps', 'put', undefined, {
    accountId: teacher.id, classId: active.class_id, op_id: opId, v: 1, batch_id: null, client_seq: 1,
    type: 'setting.set', payload: { key: 'schoolCommentClass', value: { grade: 3, classNum: 12 } },
    expect: { rev: 0 }, client_time: new Date(now).toISOString(), createdAt: now, status: 'queued',
  })
  await page.context().setOffline(true)
  await expect(relogin(page)).toHaveCount(0)
  await page.context().setOffline(false)
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await relogin(page).click()
  const root = dialog(page)
  await expect(password(root)).toBeFocused()
  await expect(root.getByText(teacher.name, { exact: true })).toBeVisible()
  await expect(root.locator('input')).toHaveCount(1)
  await expect(password(root)).toHaveAttribute('type', 'password')
  await photo(page, '到期重新登入')
  await button(root, '取消').click()
  await expect(root).toHaveCount(0)
  await expect(relogin(page)).toBeFocused()
  await relogin(page).click()
  await password(root).fill('測試01')
  reply = 'wrong'
  await relogin(root).click()
  await expect(root.getByRole('alert')).toHaveText('密碼不正確')
  reply = 'other'
  await relogin(root).click()
  await expect(root.getByRole('alert')).toHaveText('請用原老師帳號重新登入')
  expect((await readLogin(page)).token).toBe(entered.token)
  reply = 'success'
  await relogin(root).click()
  const submissions = () => calls.filter(call => call.path.endsWith('/ops'))
  try {
    await expect(root).toHaveCount(0)
    await expect.poll(() => submissions().map(call => call.body.ops.map(op => op.op_id))).toEqual([[opId]])
    expect(submissions()[0].auth).toBe(renewedToken)
    expect(await storage(page, 'queuedOps', 'get', opId)).toMatchObject({ op_id: opId })
  } finally {
    receipt.resolve()
  }
  await expect.poll(() => storage(page, 'queuedOps', 'get', opId)).toBeUndefined()
  expect(submissions()).toHaveLength(1)
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await expect(page.locator('.ppt-class-name')).toHaveText(active.value.name)
  expect((await readLogin(page)).token).toBe(renewedToken)
  expect(calls.filter(call => call.path.endsWith('/login')).slice(1).map(call => call.body.name))
    .toEqual([teacher.name, teacher.name, teacher.name])
})

test('另一分頁先登出時，延遲的重新登入不能把會話寫回', async ({ page }) => {
  const waiting = Promise.withResolvers()
  let renew = false
  const calls = await intercept(page.context(), async ({ route, path }) => {
    if (!path.endsWith('/login') || !renew) return false
    await waiting.promise
    await route.fulfill({ json: response(teacher, renewedToken) })
    return true
  })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await expect(page.locator('.ppt-class-name')).toHaveText(active.value.name)
  const second = await page.context().newPage()
  await boot(second)
  await changeLogin(page, { ...await readLogin(page), requiresLogin: true })
  await relogin(page).click()
  renew = true
  await password(dialog(page)).fill('測試01')
  await relogin(dialog(page)).click()
  try {
    await expect.poll(() => calls.filter(call => call.path.endsWith('/login')).length).toBe(2)
    await changeLogin(second, null, false)
    await expect(loginButton(page)).toBeVisible()
    await expect(dialog(page)).toHaveCount(0)
  } finally {
    waiting.resolve()
  }
  await page.waitForResponse(reply => reply.url().endsWith('/login'))
  await expect(page.locator('[data-page]')).toHaveCount(0)
  expect(await readLogin(page)).toBeUndefined()
})

for (const search of ['?demo=1', '?demo=1&scenario=comments']) {
  test(search + ' 冷啟、返回選班與重入全程不請求後端', async ({ page }) => {
    const calls = await intercept(page.context())
    await boot(page, search)
    await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
    await expect(loginButton(page)).toHaveCount(0)
    await back(page).click()
    await expect(cardButton(page, '測試班')).toBeVisible()
    await expect(button(page, '進入村莊')).toHaveCount(1)
    await photo(page, '示範班返回列表')
    await cardButton(page, '測試班').click()
    await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
    await expect(page.getByText(/登入已到期|重新登入|無法取得村莊清單/)).toHaveCount(0)
    expect(calls).toEqual([])
  })
}

test('讀取拒絕驗證時保留帳號，要求原老師重新登入', async ({ page }) => {
  let expired = true
  await intercept(page.context(), async ({ route, path }) => {
    if (!path.endsWith('/classes') || !expired) return false
    await denied(route, 401, 'AUTH_EXPIRED')
    return true
  })
  await boot(page)
  await signIn(page)
  await expect(relogin(page)).toBeVisible()
  expect(await readLogin(page)).toMatchObject({ accountId: teacher.id, requiresLogin: true })
  await relogin(page).click()
  await expect(dialog(page).getByText(teacher.name, { exact: true })).toBeVisible()
  expired = false
  await password(dialog(page)).fill('測試01')
  await relogin(dialog(page)).click()
  await expect(cardButton(page, active.value.alias)).toBeVisible()
})

test('讀不到本機登入紀錄時走原儲存錯誤出口', async ({ page }) => {
  await intercept(page.context())
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, ...options) {
      if (stores === 'localLogin' && mode === 'readonly') throw new DOMException('測試01', 'InvalidStateError')
      return transaction.call(this, stores, mode, ...options)
    }
  })
  await page.goto('./')
  await expect(page.getByRole('alert')).toHaveText('打不開這台裝置上的資料，請關掉其他呼嚕嚕小鎮分頁後重新整理')
  await expect(loginButton(page)).toHaveCount(0)
})

test('寫入登入失敗時保留表單與原儲存提示，復原後可重試', async ({ page }) => {
  const calls = await intercept(page.context())
  await boot(page)
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction
    let failLogin = true
    IDBDatabase.prototype.transaction = function (stores, mode, ...options) {
      if (failLogin && mode === 'readwrite' && Array.isArray(stores) && stores.includes('deviceSettings') &&
        stores.includes('localLogin') && stores.includes('accountSettings')) {
        failLogin = false
        throw new DOMException('測試01', 'InvalidStateError')
      }
      return transaction.call(this, stores, mode, ...options)
    }
  })
  await signIn(page)
  await expect(page.getByRole('alert')).toHaveText('打不開這台裝置上的資料，請關掉其他呼嚕嚕小鎮分頁後重新整理')
  expect(await readLogin(page)).toBeUndefined()
  expect(calls.map(call => call.path)).toEqual(['/api/v2/auth/login'])
  await loginButton(page).click()
  await expect(cardButton(page, active.value.alias)).toBeVisible()
})

test('選班沿裝置偏好與 PIN，取消留在清單，驗證後進工作畫面', async ({ page }) => {
  await intercept(page.context())
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await expect(page.locator('.ppt-class-name')).toHaveText(active.value.name)
  await page.getByRole('checkbox').check()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await saveTestPin(page)
  await back(page).click()
  await cardButton(page, active.value.alias).click()
  await expect(page.locator('.ppt-class-name')).toHaveText(active.value.name)
  await expect(pinPrompt(page)).toHaveCount(0)
  await back(page).click()
  await cardButton(page, archived.value.name).click()
  await expect(page.locator('.ppt-class-name')).toHaveText(archived.value.name)
  await expect(pinPrompt(page)).toHaveCount(0)
  await button(page, '已解鎖').click()
  await back(page).click()
  await cardButton(page, archived.value.name).click()
  await expect(pinPrompt(page)).toBeVisible()
  await button(pinPrompt(page), '取消').click()
  await expect(page.locator('[data-page]')).toHaveCount(0)
  await cardButton(page, archived.value.name).click()
  await typeTestPin(page)
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await expect(page.locator('.ppt-class-name')).toHaveText(archived.value.name)
})
