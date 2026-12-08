import { revealWorkFunctions } from './work-menu-fixture.js'
import { expect, test } from '@playwright/test'
import {
  address, captureBlobs, card, checkDownload, day, dialog, enter, evidence, exportButton, exportsOf,
  name, original, photo, readState, release, reminder, serverTime, service, setOnline, settings, shownTime,
} from './class-backup-fixture.js'
import {
  archived, back, boot, button, changeLogin, denied, intercept, origins, readLogin, secondTeacher, signIn, storage,
} from './teacher-entry-fixture.js'
import { pinHeader, saveTestPin, typeTestPin } from './pin-fixture.js'
import { PIN_PERMISSION, PIN_SETTING } from '../src/revamp/pin/pin-data.js'

test.use({ viewport: { width: 1180, height: 844 }, reducedMotion: 'reduce' })
const cannotExportOffline = '離線時不能匯出，連線後再按'
const waiting = '匯出中'
const genericError = '無法匯出備份檔，請再試一次'
const lostError = '未收到備份檔，連線後可再試'
const forbiddenError = '這個班目前無法匯出'
const notCreated = '班級建好後才能匯出'
const exact = (page, copy) => page.getByText(copy, { exact: true })
const heading = page => page.getByRole('heading', { name: '選擇村莊' })
const filename = 'ppt_backup_測試01___________測試02_20261202.json'
const enterSettings = async (page, classroom) => {
  await enter(page, classroom)
  await settings(page)
  await expect(exportButton(page)).toBeVisible({ timeout: 1800 })
}
function downloaded(page) {
  const events = []
  page.on('download', download => events.push(download))
  return events
}
const waitForDownload = page => page.waitForEvent('download', { timeout: 5000 })
async function fromPicker(page) {
  const menu = button(pinHeader(page), '更多功能')
  if (await menu.isVisible()) await menu.click()
  await back(page).click()
  await expect(heading(page)).toBeVisible()
}
async function start(page, context, model = service()) {
  const calls = await model.add(context)
  await captureBlobs(page)
  await boot(page)
  await signIn(page)
  await expect(card(page, name)).toBeVisible()
  return { calls, model }
}
const rows = page => storage(page, 'confirmedRows', 'getAll')
const operations = page => storage(page, 'queuedOps', 'getAll')
const drafts = page => storage(page, 'checkInDrafts', 'getAll')

for (const width of [1180, 820, 390]) {
  test(width + ' 設定備份可達，離線理由、鍵盤、一次下載與原生交付', async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 })
    const { calls, model } = await start(page, context)
    const response = release()
    model.export = async ({ route, body }) => {
      const backup = model.record(body.class_id)
      await response.promise
      await route.fulfill({ json: backup })
    }
    await expect(exact(card(page, name), reminder)).toBeVisible({ timeout: 1800 })
    await expect(exact(card(page, archived.value.name), reminder)).toBeVisible()
    await photo(page, '包10-選班-' + width)
    await enter(page)
    await expect.poll(async () => (await readState(page)).readSyncedSeq).toBe(1)
    const pinned = await readLogin(page)
    const [accountId, classId] = address
    await storage(page, 'checkInDrafts', 'put', undefined, { accountId, classId, draftId: '測試01', draft: { value: '測試04' } })
    await storage(page, 'classState', 'put', undefined, { ...await readState(page), accountId: 'test-account-02', last_export_at: '2026-12-03T00:00:00Z' })
    await storage(page, 'queuedOps', 'put', undefined, {
      accountId, classId, op_id: 'test-pending-01', type: 'class.update_info', status: 'paused', client_seq: 1,
      payload: { name: '測試05' },
    })
    const before = { rows: await rows(page), drafts: await drafts(page), queue: await operations(page),
      state: await readState(page), other: await readState(page, ['test-account-02', classId]) }
    const entry = await settings(page)
    const control = exportButton(page)
    await expect(control).toBeVisible()
    await expect(exact(dialog(page), '尚未匯出')).toBeVisible()
    await expect(control).toHaveAttribute('title', '從伺服器取整班資料存成檔案，檔名帶班名與日期')
    await setOnline(page, false)
    await expect(control).toBeDisabled()
    await expect(exact(dialog(page), cannotExportOffline)).toBeVisible()
    await control.focus()
    await page.keyboard.press('Enter')
    await control.scrollIntoViewIfNeeded()
    await photo(page, '包10-備份離線-' + width)
    expect(await dialog(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(exportsOf(calls)).toHaveLength(0)
    await setOnline(page, true)
    await expect(control).toBeEnabled()
    await control.focus()
    await page.keyboard.press('Tab')
    await expect(control).not.toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(control).toBeFocused()
    const events = downloaded(page)
    const downloadEvent = waitForDownload(page)
    await page.keyboard.press(width === 390 ? 'Space' : 'Enter')
    await expect(exact(dialog(page), waiting)).toBeVisible()
    await control.evaluate(element => {
      element.click()
      element.click()
    })
    await page.keyboard.press('Space')
    await page.keyboard.press('Enter')
    await expect.poll(() => exportsOf(calls).length).toBe(1)
    expect(events).toHaveLength(0)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    response.resolve()
    const download = await downloadEvent
    await checkDownload(page, download, filename, model.results[0])
    await expect(exact(dialog(page), shownTime)).toBeVisible()
    await expect(control).toBeEnabled()
    await expect(control).toBeFocused()
    expect(events).toHaveLength(1)
    expect(exportsOf(calls).map(({ body }) => body)).toEqual([{ class_id: classId }])
    expect(calls.filter(({ path }) => path.endsWith('/ops'))).toEqual([])
    expect(await rows(page)).toEqual(before.rows)
    expect(await drafts(page)).toEqual(before.drafts)
    expect(await operations(page)).toEqual(before.queue)
    expect(await readState(page, ['test-account-02', classId])).toEqual(before.other)
    expect(await readState(page)).toMatchObject({ appliedSeq: before.state.appliedSeq, readSyncedSeq: before.state.readSyncedSeq,
      last_export_at: serverTime, seenSeq: before.state.seenSeq })
    expect(await readLogin(page)).toEqual(pinned)
    await photo(page, '包10-備份完成-' + width)
    await page.keyboard.press('Escape')
    await expect(entry).toBeFocused()
    await fromPicker(page)
    await expect(exact(card(page, name), reminder)).toHaveCount(0)
  })
}

test('空班名以班級代號命名，匯出日採 UTC', async ({ page, context }) => {
  const { model } = await start(page, context)
  await enter(page)
  const unnamed = { ...original, value: { ...original.value, alias: '', name: '' } }
  model.items = [unnamed, archived]
  await page.evaluate(() => window.__pptTest.studentMode.writeRows([{
    entity: 'class', key: { class_id: 'test-class-01' }, rev: 2, value: { name: '', alias: '' },
  }], { accountId: 'test-account-01', classId: 'test-class-01' }))
  await settings(page)
  const event = waitForDownload(page)
  await exportButton(page).click({ timeout: 1800 })
  await checkDownload(page, await event, 'ppt_backup_test-class-01_20261202.json', model.results[0])
})

test('兩裝置時鐘與時區不同，回前景重讀同一伺服器匯出時間', async ({ page, browser, context }) => {
  const { model } = await start(page, context)
  const other = await browser.newContext({ timezoneId: 'America/Los_Angeles' })
  try {
    const calls = await model.add(other)
    const second = await other.newPage()
    await boot(second)
    await second.clock.setFixedTime(new Date('2026-12-02T12:00:00Z'))
    await signIn(second)
    await expect(exact(card(second, name), reminder)).toBeVisible({ timeout: 1800 })
    await enterSettings(page)
    const event = waitForDownload(page)
    await exportButton(page).click()
    await checkDownload(page, await event, filename, model.results[0])
    await expect(exact(dialog(page), shownTime)).toBeVisible()
    await expect(exact(card(second, name), reminder)).toBeVisible()
    const before = calls.filter(({ path }) => path.endsWith('/classes')).length
    await second.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect.poll(() => calls.filter(({ path }) => path.endsWith('/classes')).length).toBeGreaterThan(before)
    await expect(exact(card(second, name), reminder)).toHaveCount(0)
    await enterSettings(second)
    await expect(exact(dialog(second), shownTime)).toBeVisible()
    await second.reload()
    await enterSettings(second)
    await expect(exact(dialog(second), shownTime)).toBeVisible()
    await photo(second, '包10-第二台時間')
    await evidence('跨裝置時間', { server: model.items[0].last_export_at, shown: shownTime })
  } finally {
    await other.close()
  }
})

for (const [label, age, expected] of [
  ['七日整', 7 * day, false],
  ['七日又 23:59:59.999', 8 * day - 1, false],
  ['八日整', 8 * day, true],
  ['明確空值', null, true],
]) {
  test(label + '依清單伺服器時間判斷並保留離線結果', async ({ page, context }) => {
    const initial = age === null ? null : new Date(Date.parse(serverTime) - age).toISOString()
    const model = service([{ ...original, last_export_at: initial }, archived])
    await start(page, context, model)
    const alert = exact(card(page, name), reminder)
    await expect(alert).toHaveCount(Number(expected), { timeout: 1800 })
    await expect(exact(card(page, archived.value.name), reminder)).toBeVisible({ timeout: 1800 })
    await enter(page)
    await expect.poll(async () => (await readState(page)).readSyncedSeq).toBe(1)
    await setOnline(page, false)
    await fromPicker(page)
    await expect(exact(page, '這台裝置存過的班')).toBeVisible()
    await expect(alert).toHaveCount(Number(expected))
    model.items = [{ ...original, last_export_at: serverTime }, archived]
    await setOnline(page, true)
    await expect(alert).toHaveCount(0)
  })
}

test('舊清單沒有比較時間，已知時間可顯示且選班不猜提醒', async ({ page, context }) => {
  const model = service([{ ...original, last_export_at: serverTime }, archived])
  model.omitTime = true
  await start(page, context, model)
  await expect(exact(card(page, archived.value.name), reminder)).toHaveCount(0)
  await enterSettings(page)
  await expect(exact(dialog(page), shownTime)).toBeVisible()
  await page.keyboard.press('Escape')
  await fromPicker(page)
  model.omitTime = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(exact(card(page, archived.value.name), reminder)).toBeVisible()
})

test('舊快取只缺匯出欄位時，離線不把未知當成尚未匯出', async ({ page, context }) => {
  await start(page, context)
  await enter(page)
  await expect.poll(async () => (await readState(page)).readSyncedSeq).toBe(1)
  const state = await readState(page)
  delete state.last_export_at
  await storage(page, 'classState', 'put', undefined, state)
  await setOnline(page, false)
  await fromPicker(page)
  await expect(exact(page, '這台裝置存過的班')).toBeVisible()
  await expect(exact(card(page, name), reminder)).toHaveCount(0)
  await enterSettings(page)
  await expect(exact(dialog(page), '尚未匯出')).toHaveCount(0)
  await expect(exportButton(page)).toBeDisabled()
})

for (const [label, outcome, message] of [
  ['中途斷線', 'offline', lostError],
  ['伺服器 5xx', 'server', genericError],
  ['失權', 'forbidden', forbiddenError],
  ['登入到期', 'expired', genericError],
  ['限流', 'limited', genericError],
  ['錯誤格式', 'invalid', genericError],
  ['錯班資料', 'wrong', genericError],
  ['回應遺失但伺服器已記錄', 'lostRecorded', lostError],
  ['回應遺失且伺服器未記錄', 'lost', lostError],
]) {
  test(label + '時保留本機時間及老師會話，等待手動操作', async ({ page, context }) => {
    const { model, calls } = await start(page, context)
    await enterSettings(page)
    const owner = await readLogin(page)
    const events = downloaded(page)
    model.export = async ({ route, body }) => {
      if (outcome === 'server') return denied(route, 503, 'SERVER_BUSY')
      if (outcome === 'forbidden') return denied(route, 403, 'CLASS_FORBIDDEN')
      if (outcome === 'expired') return denied(route, 401, 'AUTH_EXPIRED')
      if (outcome === 'limited') return denied(route, 429, 'RATE_LIMITED', { retry_after: 1 })
      if (outcome === 'offline') await setOnline(page, false)
      if (outcome === 'lostRecorded') model.record(body.class_id)
      if (['offline', 'lost', 'lostRecorded'].includes(outcome)) return route.abort('internetdisconnected')
      const backup = { ...model.record(body.class_id) }
      if (outcome === 'invalid') delete backup.server_time
      if (outcome === 'wrong') backup.class_id = archived.class_id
      return route.fulfill({ json: backup })
    }
    const control = exportButton(page)
    await control.focus()
    await control.click()
    await expect(exact(dialog(page), message)).toBeVisible()
    await expect(exact(dialog(page), '尚未匯出')).toBeVisible()
    expect(events).toHaveLength(0)
    expect(await readLogin(page)).toEqual(owner)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await setOnline(page, true)
    expect(exportsOf(calls)).toHaveLength(1)
    await expect(control).toBeFocused()
    if (outcome === 'forbidden') {
      await expect(control).toBeDisabled()
      expect((await readState(page)).accessDenied).toBe(true)
    }
    if (['lostRecorded', 'lost'].includes(outcome)) {
      await page.keyboard.press('Escape')
      await fromPicker(page)
      if (outcome === 'lostRecorded') await expect(exact(card(page, name), reminder)).toHaveCount(0)
      else await expect(exact(card(page, name), reminder)).toBeVisible()
      await enterSettings(page)
      await expect(exact(dialog(page), outcome === 'lostRecorded' ? shownTime : '尚未匯出')).toBeVisible()
    }
    if (['offline', 'lost'].includes(outcome)) {
      model.export = null
      const event = waitForDownload(page)
      await exportButton(page).click()
      await checkDownload(page, await event, filename, model.results.at(-1))
      expect(exportsOf(calls)).toHaveLength(2)
    }
  })
}

test('頁面 Blob 交付錯誤仍更新匯出時間，焦點留在使用者移去的位置', async ({ page, context }) => {
  const { model, calls } = await start(page, context)
  await enterSettings(page)
  const gate = release()
  model.export = async ({ route, body }) => {
    const backup = model.record(body.class_id)
    await gate.promise
    await route.fulfill({ json: backup })
  }
  await page.evaluate(() => { URL.createObjectURL = () => { throw new Error('測試01') } })
  const events = downloaded(page)
  await exportButton(page).click()
  const clear = button(dialog(page), '清除此班級本地資料')
  await clear.focus()
  gate.resolve()
  await expect(exact(dialog(page), '已匯出，無法啟動下載')).toBeVisible()
  await expect(exact(dialog(page), shownTime)).toBeVisible()
  await expect(clear).toBeFocused()
  expect(events).toHaveLength(0)
  expect(exportsOf(calls)).toHaveLength(1)
})

test('瀏覽器接手後取消，畫面只保留伺服器匯出時間', async ({ page, context }) => {
  const { calls } = await start(page, context)
  await enterSettings(page)
  const event = waitForDownload(page)
  await exportButton(page).click()
  const download = await event
  await download.cancel()
  await expect(exact(dialog(page), shownTime)).toBeVisible()
  await expect(dialog(page).getByText(/已存檔|無法啟動下載/)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await fromPicker(page)
  await expect(exact(card(page, name), reminder)).toHaveCount(0)
  expect(exportsOf(calls)).toHaveLength(1)
})

for (const action of ['關設定', '切班', 'PIN 再鎖', '登出', '同帳新會話', '切另一帳', '另一頁清除再選']) {
  for (const reply of ['成功', '失權', '到期']) {
    test(action + '後丟棄晚到' + reply + '，原會話以外不產檔或寫回', async ({ page, context }) => {
      const { model, calls } = await start(page, context)
      await enter(page)
      if (action === 'PIN 再鎖') await saveTestPin(page)
      await settings(page)
      const control = exportButton(page)
      await expect(control).toBeVisible({ timeout: 1800 })
      const gate = release()
      const finished = release()
      // 先隔離晚到匯出回應。新會話的清單可以自己更新時間，於競態斷言後再開放最新清單。
      const listBeforeExport = model.items
      model.extra = async ({ path, route }) => {
        if (!path.endsWith('/read/classes')) return false
        await route.fulfill({ json: { classes: listBeforeExport, server_time: model.time } })
        return true
      }
      model.export = async ({ route, body }) => {
        const snapshot = reply === '成功' ? model.record(body.class_id) : null
        await gate.promise
        try {
          if (reply === '成功') await route.fulfill({ json: snapshot })
          else if (reply === '失權') await denied(route, 403, 'CLASS_FORBIDDEN')
          else await denied(route, 401, 'AUTH_EXPIRED')
        } finally {
          finished.resolve()
        }
      }
      const events = downloaded(page)
      const login = await readLogin(page)
      await control.click()
      await expect.poll(() => exportsOf(calls).length).toBe(1)
      if (action === '關設定' || action === '切班') {
        await page.keyboard.press('Escape')
        if (action === '切班') {
          await fromPicker(page)
          await enter(page, archived.value.name)
        }
      } else if (action === 'PIN 再鎖') {
        const locker = await context.newPage()
        try {
          await boot(locker)
          await enter(locker)
          await button(pinHeader(locker), '已解鎖').click()
          await expect(button(pinHeader(locker), '已鎖上')).toBeVisible()
          await expect(dialog(page)).toHaveCount(0)
          await page.bringToFront()
        } finally {
          await locker.close()
        }
      } else if (action === '另一頁清除再選') {
        const clearer = await context.newPage()
        try {
          await boot(clearer)
          await enterSettings(clearer)
          await button(dialog(clearer), '清除此班級本地資料').click()
          await button(clearer.getByRole('alertdialog'), '清除').click()
          await expect(heading(page)).toBeVisible()
          await enter(page)
        } finally {
          await clearer.close()
        }
      } else if (action === '登出') {
        await dialog(page).getByRole('tab', { name: '雲端同步', exact: true }).click()
        await button(dialog(page), '登出').click()
        await expect(button(page, '登入')).toBeVisible()
      } else {
        const nextLogin = {
          ...login, workspaceId: 'test-workspace-02',
          ...(action === '切另一帳' && { accountId: secondTeacher.id, teacherName: secondTeacher.name }),
        }
        await changeLogin(page, nextLogin)
      }
      await expect(dialog(page)).toHaveCount(0)
      const currentLogin = await readLogin(page)
      const prior = await readState(page)
      const other = await readState(page, [address[0], archived.class_id])
      await page.evaluate(() => {
        window.backupFocus = document.activeElement
        window.backupUnexpectedFocus = 0
        document.addEventListener('focusin', event => {
          if (event.target !== window.backupFocus) window.backupUnexpectedFocus++
        })
      })
      gate.resolve()
      await finished.promise
      await expect.poll(() => page.evaluate(() => window.backupBlobs.size)).toBe(0)
      expect(events).toHaveLength(0)
      expect(await readLogin(page)).toEqual(currentLogin)
      expect(await readState(page)).toEqual(prior)
      expect(await readState(page, [address[0], archived.class_id])).toEqual(other)
      expect(await page.evaluate(() => window.backupUnexpectedFocus)).toBe(0)
      await expect(page.getByText(genericError, { exact: true })).toHaveCount(0)
      await expect(page.getByText(forbiddenError, { exact: true })).toHaveCount(0)
      if (action === 'PIN 再鎖') {
        expect(currentLogin).toEqual(login)
        await expect(button(pinHeader(page), '已鎖上')).toBeVisible()
      }
      model.extra = null
      if (reply === '成功' && (action === '切班' || action === '另一頁清除再選')) {
        await fromPicker(page)
        await expect(exact(card(page, name), reminder)).toHaveCount(0)
        await enterSettings(page)
        await expect(exact(dialog(page), shownTime)).toBeVisible()
      }
    })
  }
}

test('設定保留 PIN，成功與錯誤都沿用原解鎖', async ({ page, context }) => {
  const { model } = await start(page, context)
  await enter(page)
  await saveTestPin(page)
  await button(pinHeader(page), '已解鎖').click()
  await revealWorkFunctions(page)
  await button(pinHeader(page), '村莊設定').click()
  await typeTestPin(page)
  await expect(dialog(page)).toBeVisible()
  const login = await readLogin(page)
  const pin = await storage(page, 'accountSettings', 'get', [login.accountId, PIN_SETTING])
  const grant = await storage(page, 'deviceSettings', 'get', PIN_PERMISSION)
  const event = waitForDownload(page)
  await exportButton(page).click({ timeout: 1800 })
  await checkDownload(page, await event, filename, model.results[0])
  model.export = ({ route }) => denied(route, 401, 'AUTH_EXPIRED')
  await exportButton(page).click()
  await expect(exact(dialog(page), genericError)).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  expect(await readLogin(page)).toEqual(login)
  expect(await storage(page, 'accountSettings', 'get', [login.accountId, PIN_SETTING])).toEqual(pin)
  expect(await storage(page, 'deviceSettings', 'get', PIN_PERMISSION)).toEqual(grant)
  await page.keyboard.press('Escape')
  await expect(button(pinHeader(page), '已解鎖')).toBeVisible()
})

test('兩分頁各按一次，較舊回應晚到仍保留較新時間', async ({ page, context }) => {
  const { model, calls } = await start(page, context)
  await enterSettings(page)
  const other = await context.newPage()
  await captureBlobs(other)
  await boot(other)
  await enterSettings(other)
  const gate = release()
  model.export = async ({ route, body }) => {
    const backup = model.record(body.class_id)
    if (model.results.length === 1) await gate.promise
    await route.fulfill({ json: backup })
  }
  const first = waitForDownload(page)
  await exportButton(page).click()
  await expect.poll(() => exportsOf(calls).length).toBe(1)
  model.time = '2026-12-02T19:30:00Z'
  const next = waitForDownload(other)
  await exportButton(other).click()
  await checkDownload(other, await next, filename, model.results[1])
  gate.resolve()
  await checkDownload(page, await first, filename, model.results[0])
  for (const view of [page, other]) await expect(exact(dialog(view), '上次匯出 2026/12/03 03:30')).toBeVisible()
  expect(exportsOf(calls)).toHaveLength(2)
  expect((await readState(page)).last_export_at).toBe(model.time)
  await other.close()
})

test('公開示範班備份、回選班及重新整理皆零後端請求', async ({ page, context }) => {
  const calls = await intercept(context)
  await captureBlobs(page)
  await boot(page, '?demo=1')
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  await back(page).click()
  await expect(exact(card(page, '測試班'), reminder)).toBeVisible({ timeout: 1800 })
  await enterSettings(page, '測試班')
  const event = waitForDownload(page)
  await exportButton(page).click()
  const download = await event
  const payload = await page.evaluate(async url => JSON.parse(await window.backupBlobs.get(url).text()), download.url())
  expect(payload).toMatchObject({ export_v: 1, exported_at: expect.any(String), server_time: expect.any(String),
    class_id: expect.any(String), class_seq: expect.any(Number), rows: expect.arrayContaining([expect.objectContaining({ entity: 'class' })]),
    effects: expect.any(Array), transactions: expect.any(Array), rule_versions: expect.any(Array) })
  const stamp = new Date(payload.exported_at).toISOString().slice(0, 10).replaceAll('-', '')
  await checkDownload(page, download, 'ppt_backup_測試班_' + stamp + '.json', payload)
  await expect(dialog(page).getByText(/^上次匯出 /)).toBeVisible()
  await page.keyboard.press('Escape')
  await fromPicker(page)
  await expect(exact(card(page, '測試班'), reminder)).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  await back(page).click()
  await expect(exact(card(page, '測試班'), reminder)).toHaveCount(0)
  expect(calls).toEqual([])
  await evidence('示範請求', calls)
})

for (const width of [1180, 820, 390]) {
  test(width + ' 未送出或未建成班的備份停用，清單確認後才開放', async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 })
    const model = service([])
    let created
    model.extra = async ({ route, path, body }) => {
      if (!path.endsWith('/ops')) return false
      const [operation] = body.ops
      const { name } = operation.payload
      const item = { class_id: body.class_id, class_seq: 1, rev: 1, last_export_at: null,
        value: { name, alias: '', status: 'active' } }
      const accepted = name === '測試04'
      if (accepted) created = item
      await route.fulfill({ json: { class_seq: accepted ? 1 : null, server_time: model.time,
        receipts: [{ op_id: operation.op_id, status: accepted ? 'committed' : 'rejected',
          op_type: operation.type, code: accepted ? 'OK' : 'SCOPE_FORBIDDEN', class_seq: accepted ? 1 : null, replayed: false,
          committed_at: accepted ? model.time : null, warnings: [], changes: [],
          result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }],
      } })
      return true
    }
    const calls = await model.add(context)
    await captureBlobs(page)
    await boot(page)
    await signIn(page)
    await expect(exact(page, '還沒有村莊')).toBeVisible()
    async function create(name) {
      await button(page, '＋ 建立新村莊').click()
      const form = page.getByRole('dialog', { name: '建立新村莊' })
      await form.getByLabel('班級名稱', { exact: true }).fill(name)
      await form.getByLabel('預設村民人數', { exact: true }).fill('1')
      await button(form, '建立村莊').click()
    }
    await create('測試03')
    await expect(exact(card(page, '測試03'), '沒有建成')).toBeVisible()
    await expect(exact(card(page, '測試03'), reminder)).toHaveCount(0)
    await enterSettings(page, '測試03')
    await expect(exportButton(page)).toBeDisabled()
    await expect(exact(dialog(page), notCreated)).toBeVisible()
    await expect(exact(dialog(page), '尚未匯出')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await fromPicker(page)
    const offlineRoute = origins().api.origin + '/api/v2/**'
    await page.route(offlineRoute, route => route.abort('internetdisconnected'))
    await setOnline(page, false)
    await create('測試04')
    await expect(exact(card(page, '測試04'), '尚未送出')).toBeVisible()
    await expect(exact(card(page, '測試04'), reminder)).toHaveCount(0)
    await photo(page, '包10-未建成卡-' + width)
    await enterSettings(page, '測試04')
    await expect(exportButton(page)).toBeDisabled()
    await expect(exact(dialog(page), notCreated)).toBeVisible()
    await expect(exact(dialog(page), '尚未匯出')).toHaveCount(0)
    await exportButton(page).scrollIntoViewIfNeeded()
    await photo(page, '包10-未建成備份-' + width)
    expect(exportsOf(calls)).toHaveLength(0)
    await page.unroute(offlineRoute)
    await setOnline(page, true)
    await expect.poll(() => created?.class_id).toBeTruthy()
    const key = [(await readLogin(page)).accountId, created.class_id]
    await expect.poll(async () => (await readState(page, key))?.classCreation?.outcome).toBe('committed')
    await expect(exportButton(page)).toBeDisabled()
    expect(exportsOf(calls)).toHaveLength(0)
    model.items = [created]
    const verifier = await context.newPage()
    await boot(verifier)
    await expect(exact(card(verifier, '測試04'), reminder)).toBeVisible()
    await expect(exportButton(page)).toBeEnabled()
    await verifier.close()
    await page.keyboard.press('Escape')
    await fromPicker(page)
    await expect(exact(card(page, '測試04'), reminder)).toBeVisible()
    await enterSettings(page, '測試04')
    const event = waitForDownload(page)
    await exportButton(page).click()
    await checkDownload(page, await event, 'ppt_backup_測試04_20261202.json', model.results[0])
  })
}
