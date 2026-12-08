import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { active, archived, back, boot, button, cardButton, denied, intercept, photo, readLogin, response, signIn, storage,
  teacher } from './teacher-entry-fixture.js'
import { createPinVerifier, PIN_PERMISSION } from '../src/revamp/pin/pin-data.js'
import { pinHeader, pinPrompt, saveTestPin, typeTestPin } from './pin-fixture.js'

const name = active.value.alias
const heading = page => page.getByRole('heading', { name: '選擇村莊' })
const label = '清除此班級本地資料'
const clearSettings = page => button(page.getByRole('tabpanel', { name: '一般設定' }), label)
const confirmation = (page, classroom = name) => page.getByRole('alertdialog', { name: '清除' + classroom + '在這台裝置的資料？' })
const submit = dialog => button(dialog, '清除')

async function enter(page, classroom = name) {
  await cardButton(page, classroom).click()
  const enterTown = button(page.locator('.ppt-map-topbar'), '進入小鎮')
  await expect(enterTown.or(pinHeader(page))).toBeVisible()
  if (await enterTown.isVisible()) await enterTown.click()
}

async function openSettings(page) {
  const menu = button(pinHeader(page), '更多功能')
  if (await menu.isVisible()) await menu.click()
  await button(pinHeader(page), '村莊設定').click()
  await expect(clearSettings(page)).toBeVisible()
  await clearSettings(page).scrollIntoViewIfNeeded()
}

function holdNotifications() {
  const listen = BroadcastChannel.prototype.addEventListener
  BroadcastChannel.prototype.addEventListener = function (type, listener, options) {
    if (this.name !== 'ppt-revamp-data-changed' || type !== 'message') return listen.call(this, type, listener, options)
    return listen.call(this, type, event => {
      if (!window.holdClassClearNotifications) listener(event)
    }, options)
  }
}

async function evidence(file, details) {
  const dir = process.env.PPT_TEACHER_ENTRY_SHOTS
  if (dir) await writeFile(join(dir, file + '.json'), JSON.stringify(details, null, 2) + '\n')
}

const focusedText = page => page.evaluate(() => document.activeElement?.textContent)

test.use({ reducedMotion: 'reduce' })

for (const width of [1180, 820, 390]) {
  test(width + ' 設定清除、一次確認、取消還焦及離班', async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 })
    const calls = await intercept(context)
    await boot(page)
    await signIn(page)
    await enter(page)
    const login = await readLogin(page)
    const address = [teacher.id, active.class_id]
    const draft = { accountId: address[0], classId: address[1], draftId: '測試舊草稿', draft: {} }
    if (width !== 1180) await storage(page, 'checkInDrafts', 'put', undefined, draft)
    const before = {
      confirmed: (await storage(page, 'confirmedRows', 'getAll')).length,
      drafts: (await storage(page, 'checkInDrafts', 'getAll')).map(entry => entry.draftId),
    }
    await openSettings(page)
    const clear = clearSettings(page)
    const dialog = confirmation(page)
    const cancel = button(dialog, '取消')
    await photo(page, '包6-入口-' + width)
    await clear.press(width === 390 ? 'Space' : 'Enter')
    await expect(dialog.getByText(width === 1180 ? '未結案 0 筆' : '未結案 1 筆', { exact: true })).toBeVisible()
    await expect(dialog.getByText('已經送往伺服器的請求不會被取消')).toBeVisible()
    await expect(dialog.getByText(width === 1180 ? '清除後無法復原' : '其他草稿 1 份', { exact: true })).toBeVisible()
    await expect(cancel).toBeFocused()
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.keyboard.press('Shift+Tab')
    await expect(submit(dialog)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(cancel).toBeFocused()
    const initialFocus = await focusedText(page)
    await photo(page, '包6-確認-' + width)
    await page.keyboard.press('Escape')
    await expect(clear).toBeFocused()
    const afterCancelFocus = await focusedText(page)
    if (width !== 1180) expect(await storage(page, 'checkInDrafts', 'get', [...address, draft.draftId])).toEqual(draft)
    await clear.click()
    await cancel.click()
    await expect(clear).toBeFocused()
    await clear.click()
    await submit(dialog).click()
    await expect(heading(page)).toBeFocused()
    await expect(page.getByText('已登入：測試01')).toBeVisible()
    await expect(pinHeader(page)).toHaveCount(0)
    const after = {
      confirmed: (await storage(page, 'confirmedRows', 'getAll')).length,
      drafts: (await storage(page, 'checkInDrafts', 'getAll')).map(entry => entry.draftId),
    }
    const loginAfter = await readLogin(page)
    const writes = calls.filter(call => !call.path.includes('/read/') && !call.path.endsWith('/login')).map(call => call.path)
    expect(after).toEqual({ confirmed: 0, drafts: [] })
    expect(loginAfter).toEqual(login)
    expect(writes).toEqual([])
    await evidence('包6-操作-' + width, { width, classroom: name, before, after, loginPreserved: true, writes,
      focus: { confirmation: initialFocus, afterEscape: afterCancelFocus, afterClear: await focusedText(page) } })
    await photo(page, '包6-清完-' + width)
    await enter(page)
    await expect.poll(() => storage(page, 'confirmedRows', 'getAll')).not.toEqual([])
  })
}

test('同數換項要在原框重新核對，同班分頁離班且另一班維持焦點', async ({ page, context }) => {
  await intercept(context)
  await boot(page)
  await signIn(page)
  await enter(page)
  const same = await context.newPage()
  await boot(same)
  await enter(same)
  const sleeping = await context.newPage()
  await sleeping.addInitScript(holdNotifications)
  await boot(sleeping)
  await enter(sleeping)
  await sleeping.evaluate(() => { window.holdClassClearNotifications = true })
  const other = await context.newPage()
  await boot(other)
  await enter(other, archived.value.name)
  await back(other).focus()
  const scope = { accountId: teacher.id, classId: active.class_id }
  await storage(same, 'checkInDrafts', 'put', undefined, { ...scope, draftId: '測試01', draft: true })
  await openSettings(page)
  await clearSettings(page).click()
  const dialog = confirmation(page)
  await expect(dialog.getByText('其他草稿 1 份')).toBeVisible()
  await storage(same, 'checkInDrafts', 'delete', [scope.accountId, scope.classId, '測試01'])
  await storage(same, 'checkInDrafts', 'put', undefined, { ...scope, draftId: '測試02', draft: true })
  await submit(dialog).click()
  await expect(dialog.getByText('未結案項目已更新，請重新核對')).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(1)
  await submit(dialog).click()
  await expect(heading(page)).toBeFocused()
  await expect(heading(same)).toBeVisible()
  await expect(back(sleeping)).toBeVisible()
  await sleeping.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(heading(sleeping)).toBeVisible()
  await expect(back(other)).toBeFocused()
  await evidence('包6-跨頁', {
    changedDrafts: ['測試01', '測試02'], openConfirmations: 1, immediateExit: await heading(same).isVisible(),
    exitAfterPageShow: await heading(sleeping).isVisible(), otherPageFocus: await focusedText(other),
  })
})

test('伺服器未列出的班可離線從選班清除，正常班沒有清除按鈕', async ({ page, context }) => {
  let missing = false
  const unavailable = button(page, label + '：' + name)
  await intercept(context, async ({ path, route }) => {
    if (!missing || !path.endsWith('/read/classes')) return false
    await route.fulfill({ json: { classes: [archived] } })
    return true
  })
  await boot(page)
  await signIn(page)
  await enter(page)
  await back(page).click()
  await enter(page, archived.value.name)
  missing = true
  await back(page).click()
  await expect(unavailable).toBeVisible()
  await expect(cardButton(page, name)).toHaveCount(0)
  await expect(page.getByRole('button', { name: new RegExp(label) })).toHaveCount(1)
  await context.setOffline(true)
  await expect(unavailable).toBeVisible()
  await unavailable.click()
  await submit(confirmation(page)).click()
  await expect(unavailable).toHaveCount(0)
  await expect(cardButton(page, archived.value.name)).toBeVisible()
})

test('選班清除沿老師 PIN，另頁鎖代次變動時舊確認無效', async ({ page, context }) => {
  const pin = await createPinVerifier('2468')
  let missing = false
  await intercept(context, async ({ path, route }) => {
    if (path.endsWith('/login')) {
      await route.fulfill({ json: { ...response(), pin: { status: 'set', ...pin } } })
      return true
    }
    if (!missing || !path.endsWith('/read/classes')) return false
    await route.fulfill({ json: { classes: [archived] } })
    return true
  })
  await boot(page)
  await signIn(page)
  await enter(page)
  await button(pinHeader(page), '已解鎖').click()
  missing = true
  await back(page).click()
  const unavailable = button(page, label + '：' + name)
  await unavailable.click()
  await expect(pinPrompt(page)).toBeVisible()
  await typeTestPin(page)
  const dialog = confirmation(page)
  await expect(dialog).toBeVisible()
  const permission = await storage(page, 'deviceSettings', 'get', PIN_PERMISSION)
  await storage(page, 'deviceSettings', 'put', PIN_PERMISSION, { ...permission, salt: undefined, epoch: '測試新鎖代次' })
  await submit(dialog).click()
  await expect(dialog).toHaveCount(0)
  await expect(unavailable).toBeVisible()
  await unavailable.click()
  await expect(pinPrompt(page)).toBeVisible()
  await typeTestPin(page)
  await submit(dialog).click()
  await expect(heading(page)).toBeFocused()
  await expect(unavailable).toHaveCount(0)
})

test('在途送出仍在伺服器結算一次，清除後只由重選班級讀回', async ({ page, context }) => {
  const inFlight = Promise.withResolvers()
  const release = Promise.withResolvers()
  const replied = Promise.withResolvers()
  let settled = false
  const address = [teacher.id, active.class_id]
  const calls = await intercept(context, async ({ path, route, body }) => {
    if (path.endsWith('/ops')) {
      inFlight.resolve(body.ops.map(({ op_id }) => op_id))
      await release.promise
      settled = true
      await route.fulfill({ json: { class_seq: 5, receipts: body.ops.map(({ op_id }) => ({
        op_id, replayed: false, status: 'committed', code: 'OK', changes: [],
        result: { noop: true, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: 5, committed_at: '2026-12-02T00:00:00Z',
      })) } })
      replied.resolve()
      return true
    }
    if (!settled || !path.endsWith('/read/state')) return false
    await route.fulfill({ json: {
      class_seq: 5, rows: [{ entity: 'class', rev: 2, key: { class_id: active.class_id },
        value: { ...active.value, name: '測試新名稱' } }], legacy_effects: [], payroll: [], agent_batches: [],
      transactions: { items: [], next: null }, operations: { items: [], next: null },
    } })
    return true
  })
  try {
    await boot(page)
    await signIn(page)
    await enter(page)
    await openSettings(page)
    const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
    await settings.getByLabel('村莊名稱').fill('測試新名稱')
    await button(settings, '儲存設定').click()
    const opIds = await inFlight.promise
    expect(opIds).toHaveLength(1)
    await clearSettings(page).click()
    const dialog = confirmation(page)
    await expect(dialog.getByText('待送 1 筆', { exact: true })).toBeVisible()
    await submit(dialog).click()
    await expect(heading(page)).toBeFocused()
    release.resolve()
    await replied.promise
    await expect.poll(async () => (await storage(page, 'classState', 'get', address)).seenSeq ?? 0).toBe(0)
    expect(await storage(page, 'confirmedRows', 'getAll')).toEqual([])
    expect(await storage(page, 'queuedOps', 'getAll')).toEqual([])
    expect(calls.filter(call => call.path.endsWith('/read/changes'))).toEqual([])
    await enter(page)
    await expect.poll(async () => (await storage(page, 'confirmedRows', 'getAll'))[0]?.value?.name).toBe('測試新名稱')
    const writes = calls.filter(call => call.path.endsWith('/ops')).flatMap(call => call.body.ops.map(op => op.op_id))
    expect(writes).toEqual(opIds)
    await evidence('包6-在途收據', { opIds, writes, settled, classNameAfterReentry: '測試新名稱', readSeqAfterClear: 0 })
  } finally {
    release.resolve()
  }
})

test('離線清除途中交易中止，保留原頁、資料及登入並可重試', async ({ page, context }) => {
  const calls = await intercept(context)
  await boot(page)
  await signIn(page)
  await enter(page)
  const login = await readLogin(page)
  const rows = await storage(page, 'confirmedRows', 'getAll')
  await storage(page, 'readTransactions', 'put', undefined, {
    accountId: teacher.id, classId: active.class_id, transaction_id: '測試01',
  })
  await context.setOffline(true)
  await openSettings(page)
  await clearSettings(page).click()
  const dialog = confirmation(page)
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (key) {
      if (this.name === 'readTransactions') {
        IDBObjectStore.prototype.delete = original
        throw new Error('測試交易中止')
      }
      return original.call(this, key)
    }
  })
  await submit(dialog).click()
  await expect(dialog.getByRole('alert')).toHaveText('無法清除這個班在這台裝置的資料，請再試一次')
  expect(await storage(page, 'confirmedRows', 'getAll')).toEqual(rows)
  expect(await readLogin(page)).toEqual(login)
  await submit(dialog).click()
  await expect(heading(page)).toBeFocused()
  await expect(cardButton(page, name)).toHaveCount(0)
  expect(calls.filter(call => call.path.endsWith('/logout') || call.path.includes('/ops'))).toEqual([])
  await evidence('包6-交易回滾', { confirmedRowsAtAbort: rows.length, databaseAndLoginPreserved: true,
    exitFocusAfterRetry: await focusedText(page), writes: [] })
})

test('放棄失權仍留原件，清除後授權恢復可重選班級', async ({ page, context }) => {
  const submitIds = []
  const cancelIds = []
  const calls = await intercept(context, async ({ path, route, body }) => {
    if (path === '/api/v2/ops') {
      submitIds.push(...body.ops.map(operation => operation.op_id))
    } else if (path === '/api/v2/ops/cancel') {
      cancelIds.push(body.op_id)
    } else {
      return false
    }
    await denied(route, 403, 'CLASS_FORBIDDEN')
    return true
  })
  await boot(page)
  await signIn(page)
  await enter(page)
  await openSettings(page)
  const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
  await settings.getByLabel('村莊名稱').fill('測試新名稱')
  await button(settings, '儲存設定').click()
  await expect.poll(() => submitIds.length).toBe(1)
  await settings.press('Escape')
  await page.locator('.ppt-work-topbar [data-sync-kind]').click()
  const panel = page.getByRole('dialog', { name: '連線與待送', exact: true })
  await expect(panel.getByText('目前無法存取這個班級', { exact: true })).toBeVisible()
  const abandon = button(panel, '放棄')
  await abandon.click()
  await expect(panel.getByText('要移除這台裝置上的資料，請到' + name + '的「一般設定」選「清除此班級本地資料」')).toBeVisible()
  await expect(panel.getByText('已離開班級時，可從「選擇村莊」清除')).toBeVisible()
  await expect(button(panel, '移到需要處理')).toHaveCount(0)
  await abandon.click()
  await expect.poll(() => cancelIds).toEqual([submitIds[0], submitIds[0]])
  expect((await storage(page, 'queuedOps', 'getAll')).map(operation => operation.op_id)).toEqual(submitIds)
  await panel.press('Escape')
  await openSettings(page)
  await clearSettings(page).click()
  const dialog = confirmation(page)
  await expect(dialog.getByText(/這個班不屬於目前帳號/)).toBeVisible()
  await expect(dialog.getByText(/班級日後仍可能出現/)).toBeVisible()
  await expect(dialog.getByText('待送 1 筆', { exact: true })).toBeVisible()
  await submit(dialog).click()
  await expect(heading(page)).toBeFocused()
  expect(await storage(page, 'queuedOps', 'getAll')).toEqual([])
  expect(calls.filter(call => call.path.includes('/ops'))).toHaveLength(3)
  await enter(page)
  await expect.poll(() => storage(page, 'confirmedRows', 'getAll')).not.toEqual([])
})

test('未建成班仍能從原一般設定清除', async ({ page, context }) => {
  const calls = await intercept(context)
  await boot(page)
  await signIn(page)
  await enter(page)
  const address = [teacher.id, active.class_id]
  const state = await storage(page, 'classState', 'get', address)
  await storage(page, 'classState', 'put', undefined, { ...state, notCreated: true })
  await openSettings(page)
  const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
  await expect(settings.getByText('這個班沒有建成，不能再記')).toBeVisible()
  await clearSettings(page).click()
  await submit(confirmation(page)).click()
  await expect(heading(page)).toBeFocused()
  expect(await storage(page, 'confirmedRows', 'getAll')).toEqual([])
  expect(calls.filter(call => call.path.includes('/ops') || call.path.endsWith('/logout'))).toEqual([])
})

test('公開示範清除後重整停在已登入選班且零後端請求', async ({ page, context }) => {
  const calls = await intercept(context)
  await boot(page, '?demo=1')
  const enterTown = button(page.locator('.ppt-map-topbar'), '進入小鎮')
  await expect(enterTown.or(pinHeader(page))).toBeVisible()
  if (await enterTown.isVisible()) await enterTown.click()
  const login = await readLogin(page)
  const rows = await storage(page, 'confirmedRows', 'getAll')
  expect(rows.some(row => row.entity === 'task')).toBe(true)
  const classroom = rows.find(row => row.entity === 'class').value
  await openSettings(page)
  await clearSettings(page).click()
  await submit(confirmation(page, classroom.alias || classroom.name)).click()
  await expect(heading(page)).toBeFocused()
  await page.reload()
  await expect(heading(page)).toBeVisible()
  expect(await readLogin(page)).toEqual(login)
  expect(await storage(page, 'confirmedRows', 'getAll')).toEqual([])
  expect(calls).toEqual([])
})


for (const writeFirst of [true, false]) {
  test('單班清除與學生 OP-14 交錯（' + (writeFirst ? '學生先提交' : '清除先提交') + '）', async ({ page, context }) => {
    const calls = await intercept(context)
    await context.addInitScript(holdNotifications)
    const student = await context.newPage()
    for (const tab of [page, student]) {
      await tab.setViewportSize({ width: 1180, height: 844 })
      await boot(tab, '?demo=1')
      await button(tab.locator('.ppt-map-topbar'), '進入小鎮').click()
    }
    await saveTestPin(page)
    const login = await readLogin(page)
    const [, classroom] = await Promise.all([openSettings(page), storage(page, 'confirmedRows', 'getAll').then(
      rows => rows.find(row => row.entity === 'class').value,
    )])
    const pin = await storage(page, 'deviceSettings', 'get', PIN_PERMISSION)
    await clearSettings(page).click()
    const dialog = confirmation(page, classroom.alias || classroom.name)
    await expect(dialog.getByText('未結案 0 筆', { exact: true })).toBeVisible()
    for (const tab of [page, student]) {
      await tab.evaluate(() => {
        window.holdClassClearNotifications = true
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      })
    }
    await button(pinHeader(student), '學生點收').click()
    const start = student.getByRole('alertdialog', { name: '進入學生點收？', exact: true })
    await button(start, '進入').click()
    await student.getByRole('radio', { name: '數學習作 p.12', exact: true }).check()
    const seat = student.locator('.ppt-student-mode [data-seat="1"]')
    if (writeFirst) {
      await student.getByRole('radio', { name: '缺交', exact: true }).check()
      await seat.click()
      await expect.poll(() => storage(student, 'queuedOps', 'getAll')).toMatchObject([{ type: 'submission.set_status' }])
      await submit(dialog).click()
      await expect(dialog.getByRole('alert')).toHaveText('未結案項目已更新，請重新核對')
      await expect(dialog.getByText('待送 1 筆', { exact: true })).toBeVisible()
    }
    await submit(dialog).click()
    await expect(heading(page)).toBeFocused()
    if (!writeFirst) {
      await student.getByRole('radio', { name: '準時', exact: true }).check()
      await seat.click()
    }
    await student.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(heading(student)).toBeVisible()
    expect(await storage(student, 'queuedOps', 'getAll')).toEqual([])
    expect(await storage(student, 'deviceSettings', 'get', PIN_PERMISSION)).toEqual(pin)
    expect(await storage(student, 'deviceSettings', 'get', 'studentCheckinMode')).toMatchObject({ status: 'invalid' })
    expect(await readLogin(student)).toEqual(login)
    expect(calls).toEqual([])
    await evidence('包6-學生-' + (writeFirst ? '先提交' : '晚提交'), {
      queueAfterClear: [], mode: 'invalid', loginPreserved: true, pinPreserved: true, writes: [],
    })
  })
}
