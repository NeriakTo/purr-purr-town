import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { createPinVerifier } from '../src/revamp/pin/pin-data.js'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { expand as expandComment } from './comments-fixture.js'
import { openCard, passport, tab as passportTab, taskRow } from './passport-fixture.js'
import { pinPrompt } from './pin-fixture.js'
import { active, archived, boot, button, cardButton, changeLogin, denied, intercept, now, password, readLogin,
  renewedToken, response, secondTeacher, signIn, storage, teacher } from './teacher-entry-fixture.js'

const pin = '2468'
const day = new Date('2026-11-15T09:00:00+08:00')
const screen = page => page.locator('.ppt-student-mode')
const entry = page => button(page, '學生點收')
const leave = page => button(page, '退出')
const menu = page => button(page, '更多功能')
const dialog = (page, name) => page.getByRole('alertdialog', { name, exact: true })
const setup = page => dialog(page, '先設一組老師密碼')
const confirm = page => dialog(page, '進入學生點收？')
const exit = page => dialog(page, '退出學生點收')
const field = root => root.getByLabel('老師密碼', { exact: true })
const exitField = page => exit(page).getByLabel('老師密碼（4 位數）', { exact: true })
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const teacherUI = '.ppt-app, .ppt-header, [data-page], .ppt-banners'
const storageError = '打不開這台裝置上的資料，請關掉其他呼嚕嚕小鎮分頁後重新整理'

test.use({ timezoneId: 'Asia/Taipei', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } })

async function shot(page, name) {
  const dir = process.env.PPT_STUDENT_MODE_SCREENSHOTS
  if (dir) await page.screenshot({ path: join(dir, '正式入口-' + name + '.png') })
}

async function demoWork(page, search = '?demo=1') {
  await page.clock.setFixedTime(day)
  await page.goto('./' + search)
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
}

async function finishSetup(page) {
  await field(setup(page)).fill(pin)
  await setup(page).getByLabel('再輸入一次').fill(pin)
  await button(setup(page), '設好並進入').click()
}

async function enter(page, { initial = true } = {}) {
  await entry(page).click()
  if (initial) await finishSetup(page)
  else await button(confirm(page), '進入').click()
  await noTeacher(page)
}

async function checkPin(page, digits = pin) {
  await exitField(page).fill(digits)
  await button(exit(page), '確認').click()
}

async function noTeacher(page) {
  await expect(screen(page).getByRole('heading', { name: '學生點收' })).toBeVisible()
  await expect(page.locator(teacherUI)).toHaveCount(0)
  expect(await page.locator('body').ariaSnapshot()).not.toMatch(/返回列表|村莊設定|重新登入|放棄|連線與待送|通知/)
}

// 初設 PIN 前查詢時仍在登入中，避免共用攔截器提前模擬登入過期。
async function activeSession({ route, path }) {
  if (path !== '/api/v2/auth/session') return false
  await route.fulfill({ json: response() })
  return true
}

async function realWork(page) {
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
}

for (const [width, height] of [[1180, 820], [820, 1180], [390, 844]]) {
  test(`${width}×${height} 正常入口、焦點、學生作業與本機退出`, async ({ browser, baseURL }) => {
    const mobile = width === 390
    const context = await browser.newContext({ baseURL, viewport: { width, height }, hasTouch: mobile, timezoneId: 'Asia/Taipei' })
    try {
      const calls = await intercept(context)
      const page = await context.newPage()
      await demoWork(page)
      if (mobile) {
        await menu(page).focus()
        await page.keyboard.press('Enter')
        await expect(entry(page)).toBeEnabled()
        await shot(page, '390-選單')
        await page.keyboard.press('Escape')
        await expect(menu(page)).toBeFocused()
        await menu(page).tap()
      } else {
        await expect(entry(page)).toBeEnabled()
        await shot(page, width + '-頁首')
      }
      await entry(page).focus()
      await page.keyboard.press('Enter')
      await expect(setup(page)).toBeVisible()
      await page.keyboard.press('Escape')
      if (mobile) {
        await expect(menu(page)).toBeFocused()
        await expect(menu(page)).toHaveAttribute('aria-expanded', 'false')
        await menu(page).tap()
        await entry(page).tap()
      } else {
        await expect(entry(page)).toBeFocused()
        await entry(page).click()
      }
      await finishSetup(page)
      await noTeacher(page)
      await expect(screen(page)).toContainText('測試班')
      await expect(screen(page)).toContainText('11/15 今天')
      await expect(screen(page).getByText('都送出了')).toBeVisible()
      await expect(screen(page).getByText('先選再點同學')).toBeVisible()
      await expect(leave(page)).toHaveAttribute('title', '退出要輸入老師密碼')
      await expect(screen(page).getByRole('radio', { name: '全班' })).toBeChecked()
      await expect(screen(page).getByRole('radio', { name: 'A 小隊', exact: true })).toBeVisible()
      await shot(page, width + '-學生頁')
      const member = screen(page).locator('[data-seat="1"]')
      await member.click()
      await expect(member).toContainText('缺交，待送')
      await page.reload()
      await noTeacher(page)
      await expect(member).toContainText('缺交，待送')
      await leave(page).click()
      await page.keyboard.press('Escape')
      await expect(leave(page)).toBeFocused()
      await leave(page).click()
      await checkPin(page, '0000')
      await expect(exit(page).getByRole('alert')).toHaveText('密碼不對，可以再試')
      await checkPin(page)
      await expect(page.locator('[data-page="work"]')).toBeVisible()
      if (mobile) await menu(page).tap()
      await entry(page).click()
      await expect(confirm(page)).toBeVisible()
      expect(await page.locator('html').evaluate(node => node.scrollWidth)).toBe(width)
      expect(calls).toEqual([])
    } finally {
      await context.close()
    }
  })
}

for (const source of ['學生點收', '村莊設定', '村莊設定已關閉', '直接確認']) {
  test(`別台裝置已設老師密碼，${source}`, async ({ page }) => {
    const remote = { status: 'set', ...await createPinVerifier('1357') }
    const closeEarly = source === '村莊設定已關閉'
    const gate = Promise.withResolvers()
    let configured = false
    const calls = await intercept(page.context(), async ({ route, path }) => {
      if (path.endsWith('/session')) {
        await route.fulfill({ json: configured ? { ...response(), pin: remote } : response() })
      } else if (path.endsWith('/pin')) {
        if (closeEarly) await gate.promise
        await denied(route, 401, 'LOGIN_FAILED')
      } else return false
      return true
    })
    await realWork(page)
    if (source === '直接確認') {
      configured = true
      await entry(page).click()
      await expect(confirm(page)).toBeVisible()
      await expect(confirm(page).locator('input')).toHaveCount(0)
      expect(calls.some(call => call.path.endsWith('/pin'))).toBe(false)
      return
    }
    const settings = source === '村莊設定' || closeEarly
    const root = settings ? page.getByRole('dialog', { name: '村莊設定' }) : setup(page)
    if (settings && await menu(page).isVisible()) await menu(page).click()
    if (settings) await button(page.locator('.ppt-work-topbar'), '村莊設定').click()
    else await entry(page).click()
    await root.getByLabel(settings ? '四位數 PIN' : '老師密碼', { exact: true }).fill(pin)
    await root.getByLabel('再輸入一次').fill(pin)
    configured = true
    await button(root, settings ? '儲存 PIN' : '設好並進入').click()
    if (closeEarly) {
      try {
        await expect.poll(() => calls.some(call => call.path.endsWith('/pin'))).toBe(true)
        await page.keyboard.press('Escape')
        await expect(root).toBeHidden()
      } finally {
        gate.resolve()
      }
    }
    if (settings) await expect(root).toBeHidden()
    await expect(page.getByText('這個帳號已在別台裝置設過老師密碼，請關閉後再試一次。', { exact: true })).toBeVisible()
    await expect(page.getByText('儲存 PIN 失敗', { exact: false })).toHaveCount(0)
  })
}

test('先設 PIN 驗格式、兩次輸入、儲存失敗及原班仍有效', async ({ page }) => {
  let accept = false
  await intercept(page.context(), async ({ route, path }) => {
    if (!path.endsWith('/pin') || accept) return false
    await denied(route, 503, 'SERVER_BUSY')
    return true
  })
  await realWork(page)
  await entry(page).click()
  await field(setup(page)).fill('12')
  await setup(page).getByLabel('再輸入一次').fill('12')
  await button(setup(page), '設好並進入').click()
  await expect(setup(page).getByRole('alert')).toHaveText('請輸入四位數字')
  await field(setup(page)).fill(pin)
  await button(setup(page), '設好並進入').click()
  await expect(setup(page).getByRole('alert')).toHaveText('兩次 PIN 不相同')
  await setup(page).getByLabel('再輸入一次').fill(pin)
  await button(setup(page), '設好並進入').click()
  await expect(setup(page).getByRole('alert')).toHaveText('儲存 PIN 失敗，請稍後再試。')
  await expect(screen(page)).toHaveCount(0)
  accept = true
  await button(setup(page), '設好並進入').click()
  await noTeacher(page)
  expect(await storage(page, 'accountSettings', 'get', [teacher.id, 'teacherPin'])).toMatchObject({ status: 'set' })
  await expect(screen(page).getByText('今天沒有要收的作業')).toBeVisible()
  await expect(screen(page).getByRole('radiogroup')).toHaveCount(0)
  await leave(page).click()
  await checkPin(page)
  await expect(page.locator('[data-page="work"]')).toBeVisible()
  await entry(page).click()
  await expect(confirm(page)).toBeVisible()
  await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), { accountId: teacher.id, classId: 'test-class-02' })
  if (await confirm(page).isVisible()) await button(confirm(page), '進入').click()
  await expect(confirm(page)).toBeHidden()
  await expect(screen(page)).toHaveCount(0)
})

test('未建成班級停用學生入口', async ({ page }) => {
  await demoWork(page)
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
  await expect(entry(page)).toBeDisabled()
})

test('另外一頁封存後，回前景的學生仍可查閱及用原 PIN 退出', async ({ page, context }) => {
  const requests = await intercept(context)
  await demoWork(page)
  const peer = await context.newPage()
  await boot(peer, '?demo=1')
  await page.bringToFront()
  await enter(page)
  const member = screen(page).locator('[data-seat="1"]')
  await expect(member).toBeEnabled()
  const pinKey = [DEMO_SCOPE.accountId, 'teacherPin']
  const pinBefore = await storage(page, 'accountSettings', 'get', pinKey)
  const login = await readLogin(page)
  const original = await storage(page, 'queuedOps', 'getAll')
  const key = [DEMO_SCOPE.accountId, DEMO_SCOPE.classId]
  const state = await storage(peer, 'classState', 'get', key)
  await storage(peer, 'classState', 'put', undefined, {
    ...state, classSummary: { ...state?.classSummary, status: 'archived' }, classSummaryRev: 8,
  })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await noTeacher(page)
  await expect(screen(page)).toContainText('這個班已封存，不能再記')
  await expect(screen(page)).toContainText('這個班暫時不能點收，請交給老師')
  await expect(member).toBeDisabled()
  for (const name of ['準時', '遲交', '缺交', '收回']) {
    await expect(screen(page).getByRole('radio', { name, exact: true })).toBeDisabled()
  }
  await shot(page, '已封存學生點收')
  await leave(page).click()
  await checkPin(page)
  await expect(screen(page)).toHaveCount(0)
  await expect(page.locator('[data-page="work"]')).toBeVisible()
  expect(await storage(page, 'queuedOps', 'getAll')).toEqual(original)
  expect(await storage(page, 'accountSettings', 'get', pinKey)).toEqual(pinBefore)
  expect(await readLogin(page)).toEqual(login)
  expect(requests).toEqual([])
})

for (const broadcast of [true, false]) {
  test(`跨分頁（BroadcastChannel ${broadcast}）：卸載視窗、保留資料、重新載入及歷史復原`, async ({ page, context }) => {
    const calls = await intercept(context)
    await context.addInitScript(enabled => {
      if (!enabled) Object.defineProperty(window, 'BroadcastChannel', { value: undefined })
      window.teacherMounts = []
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches('.ppt-app') || node.querySelector('.ppt-app'))) window.teacherMounts.push('老師畫面')
        }
      }).observe(document, { childList: true, subtree: true })
    }, broadcast)
    await demoWork(page)
    const other = await context.newPage()
    await demoWork(other)
    await openCard(other)
    await passportTab(other, '編輯資料').click()
    await passport(other).getByRole('textbox', { name: '村民姓名' }).fill('測試99')
    const commentsTab = await context.newPage()
    await demoWork(commentsTab, '?demo=1&scenario=comments')
    await button(commentsTab, '評語助手').click()
    const comments = commentsTab.getByRole('dialog', { name: '評語助手' })
    await expandComment(comments)
    await expect(comments.getByLabel('觀察紀錄', { exact: true })).toBeEditable()
    await comments.getByLabel('觀察紀錄', { exact: true }).fill('測試98')
    const ids = await page.evaluate(() => window.__pptTest.demoClass.createPending())
    const draft = { ...DEMO_SCOPE, draftId: 'test-draft', selected: ['測試01'] }
    await storage(page, 'checkInDrafts', 'put', undefined, draft)
    await enter(page)
    await noTeacher(other)
    await noTeacher(commentsTab)
    const opened = await context.newPage()
    for (const path of ['./', './?demo=1', './']) {
      await opened.goto(path)
      await noTeacher(opened)
      expect(await opened.evaluate(() => window.teacherMounts)).toEqual([])
    }
    await opened.goBack()
    await noTeacher(opened)
    await opened.goForward()
    await noTeacher(opened)
    await opened.reload()
    await noTeacher(opened)
    expect(await opened.evaluate(() => window.teacherMounts)).toEqual([])
    expect((await inspect(page)).queue.map(op => op.op_id)).toEqual(ids)
    expect(await storage(page, 'checkInDrafts', 'get', [draft.accountId, draft.classId, draft.draftId])).toEqual(draft)
    const dir = process.env.PPT_STUDENT_MODE_SCREENSHOTS
    if (dir) await writeFile(join(dir, `跨分頁-${broadcast}.json`), JSON.stringify({
      tree: await opened.locator('body').ariaSnapshot(), ids, calls,
      teacherMounts: await opened.evaluate(() => window.teacherMounts),
    }, null, 2))
    await leave(opened).click()
    await checkPin(opened)
    for (const tab of [page, other, commentsTab, opened]) {
      await expect(tab.locator('[data-page="work"]')).toBeVisible()
      await expect(tab.getByRole('dialog')).toHaveCount(0)
    }
    await openCard(other)
    await passportTab(other, '編輯資料').click()
    await expect(pinPrompt(other)).toHaveCount(0)
    await expect(passport(other).getByRole('textbox', { name: '村民姓名' })).toHaveValue('測試01')
    expect((await inspect(page)).queue.map(op => op.op_id)).toEqual(ids)
    expect(calls).toEqual([])
  })
}

test('帳號失效後各分頁走可用入口，舊學生及老師班務卸載', async ({ page, context }) => {
  await demoWork(page)
  await enter(page)
  const other = await context.newPage()
  await other.goto('./')
  await noTeacher(other)
  await changeLogin(page, null, false)
  for (const tab of [page, other]) {
    await expect(button(tab, '登入')).toBeVisible()
    await expect(screen(tab)).toHaveCount(0)
    await expect(tab.locator('[data-page]')).toHaveCount(0)
  }
})

function failModeTransaction(page, mode) {
  return page.addInitScript(kind => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (window.failStudentMode && mode === kind && Array.from(stores).includes('deviceSettings') &&
          Array.from(stores).includes('classState')) throw new DOMException('測試01', 'AbortError')
      return transaction.call(this, stores, mode, options)
    }
  }, mode)
}

test('啟動時讀不到保存模式，保持老師畫面未掛載', async ({ page }) => {
  await failModeTransaction(page, 'readonly')
  await page.addInitScript(() => { window.failStudentMode = true })
  await page.goto('./')
  await expect(page.locator('.ppt-app[data-app-status="error"]').getByRole('alert')).toHaveText(storageError)
  await expect(page.locator('.ppt-header, [data-page], .ppt-banners')).toHaveCount(0)
})

test('模式提交失敗仍留原畫面，重試後可切換', async ({ page }) => {
  await failModeTransaction(page, 'readwrite')
  await demoWork(page)
  await enter(page)
  await leave(page).click()
  await page.evaluate(() => { window.failStudentMode = true })
  await checkPin(page)
  await expect(exit(page).getByRole('alert')).toHaveText(storageError)
  await expect(screen(page)).toBeVisible()
  await page.evaluate(() => { window.failStudentMode = false })
  await checkPin(page)
  await entry(page).click()
  await page.evaluate(() => { window.failStudentMode = true })
  await button(confirm(page), '進入').click()
  await expect(confirm(page).getByRole('alert')).toHaveText(storageError)
  await expect(screen(page)).toHaveCount(0)
})

test('離線冷卻跨頁、取消、重整存續，10 秒邊界與共用 PIN 次數獨立', async ({ page, context }) => {
  const calls = await intercept(context)
  await demoWork(page)
  await enter(page)
  const other = await context.newPage()
  await other.clock.setFixedTime(day)
  await other.goto('./')
  await leave(other).click()
  await leave(page).click()
  for (let count = 1; count <= 4; count++) {
    await checkPin(page, '0000')
    await expect(exit(page).getByRole('alert')).toHaveText('密碼不對，可以再試')
    await expect(exitField(page)).toBeEnabled()
    await expect(exitField(page)).toHaveValue('')
  }
  await checkPin(page, '0000')
  await expect(exit(other).getByRole('alert')).toHaveText('連錯 5 次，請等 10 秒再試')
  await shot(page, '冷卻')
  await page.keyboard.press('Escape')
  await leave(page).click()
  await expect(exitField(page)).toBeDisabled()
  await page.reload()
  await leave(page).click()
  await expect(exitField(page)).toBeDisabled()
  await context.setOffline(true)
  await expect(button(exit(page), '老師帳號退出')).toBeDisabled()
  await expect(exit(page)).toContainText('連線後可以用老師帳號登入退出')
  await page.clock.setFixedTime(new Date(day.getTime() + 9999))
  await expect(exit(page).getByRole('alert')).toHaveText('連錯 5 次，請等 1 秒再試')
  await expect(button(exit(page), '確認')).toBeDisabled()
  await page.clock.setFixedTime(new Date(day.getTime() + 10_000))
  await expect(exitField(page)).toBeEnabled()
  await checkPin(page, '0000')
  await expect(exit(page).getByRole('alert')).toHaveText('密碼不對，可以再試')
  expect(await storage(page, 'accountSettings', 'get', [DEMO_SCOPE.accountId, 'teacherPinFailures']))
    .toMatchObject({ failedAttempts: 0, lockedUntil: 0 })
  await checkPin(page)
  await expect(page.locator('[data-page="work"]')).toBeVisible()
  await expect(other.locator('[data-page="work"]')).toBeVisible()
  expect(calls).toEqual([])
})

test('到期仍可改點及收回，原 OP-14 編號、順序及繳交資料保留', async ({ page, context }) => {
  const calls = await intercept(context)
  await demoWork(page)
  await enter(page)
  const card = screen(page).locator('[data-seat="1"]')
  const initial = await inspect(page)
  const login = await readLogin(page)
  await card.click()
  await expect(screen(page).getByText('還沒送出 1 位', { exact: true })).toBeVisible()
  await page.evaluate(() => window.__pptTest.demoClass.expireLogin())
  for (const [name, label] of [['準時', '準時'], ['收回', '待收']]) {
    await screen(page).getByRole('radio', { name, exact: true }).check()
    await card.click()
    await expect(card).toContainText(`${label}，待送`)
  }
  await expect(screen(page).getByText('還沒送出 1 位', { exact: true })).toBeVisible()
  await changeLogin(page, login)
  await expect.poll(async () => Boolean((await inspect(page)).summary.login)).toBe(false)
  await page.evaluate(() => window.__pptTest.demoClass.pauseOnePending())
  await expect.poll(async () => Boolean((await inspect(page)).summary.pause)).toBe(true)
  await expect(screen(page).getByText('還沒送出 1 位', { exact: true })).toBeVisible()
  await expect(screen(page).getByText('還沒送出 1 位', { exact: true }).locator('xpath=ancestor::button')).toHaveCount(0)
  await context.setOffline(true)
  await expect(screen(page).getByText('離線，連線後自動送出')).toBeVisible()
  await noTeacher(page)
  const operations = (await inspect(page)).queue
  expect(operations.map(item => item.type)).toEqual(Array(3).fill('submission.set_status'))
  expect(operations.map(item => item.payload.status)).toEqual(['missing', 'on_time', 'pending'])
  expect(new Set(operations.map(item => item.op_id)).size).toBe(3)
  expect(operations.map(item => item.client_seq)).toEqual([1, 2, 3])
  expect(operations.map(item => item.expect)).toEqual([
    { rev: 1 }, { after_op: operations[0].op_id }, { after_op: operations[1].op_id },
  ])
  expect(operations.every(item => item.payload.only_if_no_proposal === undefined && !item.checkinRound)).toBe(true)
  expect((await inspect(page)).rows).toEqual(initial.rows)
  await context.setOffline(false)
  await page.reload()
  await noTeacher(page)
  expect((await inspect(page)).queue.map(item => item.op_id)).toEqual(operations.map(item => item.op_id))
  expect(calls).toEqual([])
})

test('老師帳號固定，限流、異帳、取消晚到及重新登入後回班', async ({ page, context }) => {
  let reply
  const calls = await intercept(context, async ({ route, path }) => {
    if (!path.endsWith('/login') || !reply) return false
    await reply(route)
    return true
  })
  await realWork(page)
  await enter(page)
  await expect(screen(page).getByText('今天沒有要收的作業')).toBeVisible()
  await expect(screen(page).getByRole('radio')).toHaveCount(0)
  await leave(page).click()
  await button(exit(page), '老師帳號退出').click()
  const form = dialog(page, '用老師帳號登入退出')
  await expect(form).toContainText('帳號是這台裝置目前登入的那一個，不能改')
  await expect(form).toContainText(teacher.name)
  await expect(form.locator('input')).toHaveCount(1)
  await shot(page, '帳號退出')
  await password(form).fill('測試01')
  for (const [send, message] of [
    [route => denied(route, 401, 'LOGIN_FAILED'), '密碼不正確'],
    [route => denied(route, 429, 'RATE_LIMITED', { retry_after: 1, reason: 'bucket_busy' }), /有人正在嘗試這個帳號/],
    [route => route.fulfill({ json: response(secondTeacher) }), '請用原老師帳號重新登入'],
  ]) {
    reply = send
    await button(form, '登入並退出').click()
    await expect(form.getByRole('alert')).toHaveText(message)
    await expect(screen(page)).toBeVisible()
  }
  const gate = Promise.withResolvers()
  const received = Promise.withResolvers()
  reply = async route => {
    received.resolve()
    await gate.promise
    await route.fulfill({ json: response(teacher, renewedToken) })
  }
  await button(form, '登入並退出').click()
  try {
    await received.promise
    await expect(button(form, '登入中')).toBeDisabled()
    await password(form).press('Enter')
    expect(calls.filter(call => call.path.endsWith('/login'))).toHaveLength(5)
    await button(form, '取消').click()
  } finally {
    gate.resolve()
  }
  await noTeacher(page)
  expect((await readLogin(page)).token).not.toBe(renewedToken)
  if (await exit(page).isVisible()) await page.keyboard.press('Escape')
  await expect(leave(page)).toBeFocused()
  await leave(page).click()
  await context.setOffline(true)
  await expect(button(exit(page), '老師帳號退出')).toBeDisabled()
  await context.setOffline(false)
  await button(exit(page), '老師帳號退出').click()
  reply = route => route.fulfill({ json: response(teacher, renewedToken) })
  await password(form).fill('測試01')
  await button(form, '登入並退出').click()
  await expect(page.locator('[data-page="work"]')).toBeVisible()
  expect((await readLogin(page)).token).toBe(renewedToken)
  expect(calls.filter(call => call.path.endsWith('/login')).map(call => call.body.name)).toEqual(Array(6).fill(teacher.name))
  expect(calls.some(call => /logout|reset/.test(call.path))).toBe(false)
  await shot(page, '復線退出')
})

test('雙頁確認與失序的重讀通知共用同一模式，舊帳號不復原班務', async ({ page, context }) => {
  const secondActive = { ...archived, value: { ...archived.value, status: 'active' } }
  await intercept(context, activeSession, { classes: [secondActive, active] })
  await realWork(page)
  await enter(page)
  await leave(page).click()
  await checkPin(page)
  const other = await context.newPage()
  await boot(other)
  await cardButton(other, '測試班02').click()
  await expect(pinPrompt(other)).toHaveCount(0)
  await button(other.locator('.ppt-map-topbar'), '進入小鎮').click()
  for (const tab of [page, other]) await entry(tab).click()
  const attempts = await Promise.allSettled([page, other].map(tab => button(confirm(tab), '進入').click({ timeout: 1500 })))
  expect(attempts.some(result => result.status === 'fulfilled')).toBe(true)
  for (const tab of [page, other]) await noTeacher(tab)
  const names = await Promise.all([page, other].map(tab => screen(tab).locator('.ppt-student-mode__class strong').textContent()))
  expect(['測試班01', '測試班02']).toContain(names[0])
  expect(names[0]).toBe(names[1])
  await leave(other).click()
  await checkPin(other)
  await page.evaluate(() => {
    const channel = new BroadcastChannel('ppt-revamp-data-changed')
    channel.postMessage(null)
    channel.postMessage(null)
    channel.close()
  })
  for (const tab of [page, other]) {
    await expect(tab.locator('[data-page="work"]')).toBeVisible()
    await expect(tab.locator('.ppt-class-name')).toHaveText(names[0])
  }
})

test('停用跨頁通知時無法提交學生模式', async ({ page, context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, 'BroadcastChannel', { value: undefined })
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (window.disableSignals) throw new DOMException('測試01', 'SecurityError')
      return setItem.call(this, key, value)
    }
  })
  await demoWork(page)
  await enter(page)
  await leave(page).click()
  await checkPin(page)
  await entry(page).click()
  await page.evaluate(() => { window.disableSignals = true })
  await button(confirm(page), '進入').click()
  await expect(confirm(page).getByRole('alert')).toHaveText(storageError)
  await expect(screen(page)).toHaveCount(0)
})

test('併發 PIN 比對以交易提交順序為準，第五次錯誤擋住晚完成的正確驗證', async ({ page, context }) => {
  await demoWork(page)
  await enter(page)
  const other = await context.newPage()
  await other.addInitScript(() => {
    const original = SubtleCrypto.prototype.deriveBits
    SubtleCrypto.prototype.deriveBits = async function (...args) {
      const bits = await original.apply(this, args)
      if (window.holdPin) {
        await new Promise(resolve => { window.releasePin = resolve })
      }
      return bits
    }
  })
  await other.clock.setFixedTime(day)
  await other.goto('./')
  await leave(other).click()
  await leave(page).click()
  for (let count = 0; count < 4; count++) {
    await checkPin(page, '0000')
    await expect(exitField(page)).toHaveValue('')
  }
  await other.evaluate(() => { window.holdPin = true })
  await checkPin(other)
  await other.waitForFunction(() => Boolean(window.releasePin))
  await checkPin(page, '0000')
  await expect(exit(page).getByRole('alert')).toHaveText('連錯 5 次，請等 10 秒再試')
  await other.evaluate(() => window.releasePin())
  await expect(exit(other)).toHaveAttribute('aria-modal', 'true')
  await expect(exit(other).locator('form')).toHaveAttribute('aria-busy', 'false')
  await expect(exit(other).getByRole('alert')).toHaveText('連錯 5 次，請等 10 秒再試')
  await expect(screen(other)).toBeVisible()
})

test('原班帳號退出沿原 OP-14 編號送出，待收據才結算', async ({ page, context }) => {
  const student = '00000000-0000-4000-8000-000000000001'
  const task = '00000000-0000-4000-8000-000000000002'
  const scope = { accountId: teacher.id, classId: active.class_id }
  const onReceipt = Promise.withResolvers()
  const received = Promise.withResolvers()
  let renewed = false
  const calls = await intercept(context, async ({ route, path, body, auth }) => {
    if (renewed && path.endsWith('/login')) {
      await route.fulfill({ json: response(teacher, renewedToken) })
      return true
    }
    if (path.endsWith('/state')) {
      const date = '2026-12-02'
      const rows = [
        { entity: 'class', key: { class_id: active.class_id }, value: active.value },
        { entity: 'student', key: { student_id: student }, value: { name: '測試01', seat_number: 1, enrollment_status: 'enrolled' } },
        { entity: 'task', key: { task_id: task }, value: { title: '測試作業01', due_on: date, published_on: date, task_type: '作業' } },
        { entity: 'submission', key: { task_id: task, student_id: student }, value: { assignment_active: true, status: 'pending' } },
      ].map(row => ({ ...row, rev: 1 }))
      const stream = { items: [], next: null }
      await route.fulfill({ json: { class_seq: 1, rows, legacy_effects: [], payroll: [], agent_batches: [], operations: stream, transactions: stream } })
      return true
    }
    if (path.endsWith('/ops')) {
      received.resolve({ body, auth })
      await onReceipt.promise
      const time = new Date(now).toISOString()
      await route.fulfill({ json: { class_seq: 2, server_time: time, receipts: body.ops.map(op => ({
        op_id: op.op_id, op_type: op.type, replayed: false, status: 'committed', code: 'OK', warnings: [], changes: [{
          entity: 'submission', key: { task_id: task, student_id: student }, prev_rev: op.expect.rev, rev: op.expect.rev + 1,
          last_op_id: op.op_id, basis_rev: op.expect.rev + 1, value: { assignment_active: true, status: op.payload.status },
        }],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: 2, committed_at: time,
      })) } })
      return true
    }
    return activeSession({ route, path })
  })
  const readings = () => page.evaluate(value => window.__pptTest.studentMode.inspect(value), scope)
  await realWork(page)
  await enter(page)
  const member = screen(page).locator('[data-seat="1"]')
  await expect(member).toBeVisible()
  const initial = await readings()
  await changeLogin(page, { ...await readLogin(page), requiresLogin: true })
  await expect.poll(async () => (await readings()).summary.login).toBeTruthy()
  await member.click()
  await expect(member).toContainText('缺交，待送')
  const queued = (await readings()).queue[0]
  expect(queued.type).toBe('submission.set_status')
  expect(calls.filter(call => call.path.endsWith('/ops'))).toHaveLength(0)
  await leave(page).click()
  await button(exit(page), '老師帳號退出').click()
  const form = dialog(page, '用老師帳號登入退出')
  renewed = true
  await password(form).fill('測試01')
  await button(form, '登入並退出').click()
  try {
    await expect(page.locator('[data-page="work"]')).toBeVisible()
    const { body, auth } = await received.promise
    expect(auth).toBe(renewedToken)
    expect(body).toMatchObject({ class_id: active.class_id, ops: [{ op_id: queued.op_id, client_seq: queued.client_seq }] })
    expect((await readings()).queue.map(op => op.op_id)).toEqual([queued.op_id])
  } finally {
    onReceipt.resolve()
  }
  await expect.poll(async () => (await readings()).queue.length).toBe(0)
  const settled = await readings()
  expect(initial.rows.find(row => row.entity === 'submission')).toMatchObject({ rev: 1, value: { status: 'pending' } })
  expect(settled.rows.find(row => row.entity === 'submission')).toMatchObject({ rev: 2, value: { status: 'missing' } })
  await openCard(page)
  await expect(taskRow(page, task)).toContainText('缺交')
  await taskRow(page, task).locator('[data-ppt-status="on_time"]').click()
  await expect.poll(() => calls.filter(call => call.path.endsWith('/ops')).at(-1)?.body.ops[0]).toMatchObject({
    type: 'submission.set_status', payload: { task_id: task, student_id: student, status: 'on_time' }, expect: { rev: 2 },
  })
  expect(settled.transactions).toEqual(initial.transactions)
  expect(calls.filter(call => call.path.includes('/auth/')).map(call => call.path)).toEqual([
    '/api/v2/auth/login', '/api/v2/auth/session', '/api/v2/auth/pin', '/api/v2/auth/login',
  ])
  const dir = process.env.PPT_STUDENT_MODE_SCREENSHOTS
  if (dir) await writeFile(join(dir, '原編號續送.json'), JSON.stringify({
    op_id: queued.op_id, sent: calls.filter(call => call.path.endsWith('/ops')).map(call => call.body),
    beforeReceipt: [queued.op_id], finalQueue: settled.queue, authPaths: calls.filter(call => call.path.includes('/auth/')).map(call => call.path),
  }, null, 2))
})

test('舊模式的老師驗證晚到，不能退出下一次學生點收或更新會話', async ({ page, context }) => {
  const oldResponse = Promise.withResolvers()
  const authReceived = Promise.withResolvers()
  let hold = false
  await intercept(context, async ({ route, path }) => {
    if (!hold || !path.endsWith('/login')) return activeSession({ route, path })
    authReceived.resolve()
    await oldResponse.promise
    await route.fulfill({ json: response(teacher, renewedToken) })
    return true
  })
  await page.addInitScript(() => {
    const listen = BroadcastChannel.prototype.addEventListener
    BroadcastChannel.prototype.addEventListener = function (type, handler, options) {
      if (type !== 'message') return listen.call(this, type, handler, options)
      return listen.call(this, type, event => { if (!window.holdNotifications) handler(event) }, options)
    }
    document.addEventListener('visibilitychange', event => {
      if (window.holdNotifications) event.stopImmediatePropagation()
    }, true)
  })
  await realWork(page)
  await enter(page)
  const oldLogin = await readLogin(page)
  const other = await context.newPage()
  await other.goto('./')
  await noTeacher(other)
  await page.evaluate(() => { window.holdNotifications = true })
  await leave(page).click()
  await button(exit(page), '老師帳號退出').click()
  const form = dialog(page, '用老師帳號登入退出')
  hold = true
  await password(form).fill('測試01')
  await button(form, '登入並退出').click()
  try {
    await authReceived.promise
    await leave(other).click()
    await checkPin(other)
    await expect(other.locator('[data-page="work"]')).toBeVisible()
    await enter(other, { initial: false })
  } finally {
    oldResponse.resolve()
  }
  await expect(form.getByRole('alert')).toHaveText('登入狀態已變更，請重新操作')
  expect(await readLogin(page)).toEqual(oldLogin)
  await noTeacher(other)
})

test('從歷史快取回到原老師文件時先檢查保存模式', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, timezoneId: 'Asia/Taipei' })
  try {
    const page = await context.newPage()
    await demoWork(page)
    const old = await context.newPage()
    await old.addInitScript(() => {
      window.historyRestored = false
      window.historyTeacherMounts = 0
      window.addEventListener('pageshow', event => { window.historyRestored ||= event.persisted })
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches('.ppt-app') || node.querySelector('.ppt-app'))) window.historyTeacherMounts++
        }
      }).observe(document, { childList: true, subtree: true })
    })
    await demoWork(old)
    await old.evaluate(() => { window.historyTeacherMounts = 0 })
    await old.goto('./?demo=1&觀察=測試01')
    await enter(page)
    await old.goBack()
    await noTeacher(old)
    const result = await old.evaluate(() => ({ restored: window.historyRestored, mounts: window.historyTeacherMounts }))
    expect(result.mounts).toBe(0)
    if (!result.restored) {
      await old.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      })
      await noTeacher(old)
      expect(await old.evaluate(() => window.historyTeacherMounts)).toBe(0)
    }
    const dir = process.env.PPT_STUDENT_MODE_SCREENSHOTS
    if (dir) await writeFile(join(dir, '歷史快取.json'), JSON.stringify(result, null, 2))
  } finally {
    await context.close()
  }
})

async function watchRootVisibility(page) {
  await page.evaluate(() => {
    window.rootVisibilityChanges = []
    new MutationObserver(records => {
      for (const record of records) window.rootVisibilityChanges.push(record.oldValue)
    }).observe(document.getElementById('root'), { attributeFilter: ['hidden'], attributeOldValue: true })
  })
}

function changeVisibility(page, state, hidden = state === 'hidden') {
  return page.evaluate(({ state, hidden }) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }, { state, hidden })
}

test('老師地圖分頁切回可見時保留原畫布且全程可見', async ({ page, context }) => {
  await intercept(context)
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.clock.setFixedTime(day)
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(() => window.__pptTest.mapPage.selectLiveIsland())
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  const canvas = page.locator('.ppt-map-island')
  await expect(canvas).toBeVisible()
  const original = await canvas.elementHandle()
  await watchRootVisibility(page)

  await changeVisibility(page, 'hidden')
  await changeVisibility(page, 'visible')

  expect(await page.evaluate(() => window.rootVisibilityChanges)).toEqual([])
  await expect(canvas).toBeVisible()
  expect(await canvas.evaluate((node, initial) => node === initial, original)).toBe(true)
})

test('老師工作頁收到 popstate 時保留開啟的村民護照且全程可見', async ({ page, context }) => {
  await intercept(context)
  await demoWork(page)
  await openCard(page)
  await watchRootVisibility(page)

  await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')))

  await expect(passport(page)).toBeVisible()
  expect(await page.evaluate(() => window.rootVisibilityChanges)).toEqual([])
})

test('老師分頁漏收跨分頁通知時切回可見會進入學生點收', async ({ page, context }) => {
  await intercept(context)
  await page.addInitScript(() => {
    window.missedStudentModeNotifications = 0
    const listen = BroadcastChannel.prototype.addEventListener
    BroadcastChannel.prototype.addEventListener = function (type, handler, options) {
      if (type !== 'message' || this.name !== 'ppt-revamp-data-changed') return listen.call(this, type, handler, options)
      return listen.call(this, type, event => {
        if (window.holdNotifications) window.missedStudentModeNotifications++
        else handler(event)
      }, options)
    }
    window.studentModeReads = 0
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, ...args) {
      if (Array.isArray(stores) && stores.includes('deviceSettings') && args[0] === 'readonly') window.studentModeReads++
      return transaction.call(this, stores, ...args)
    }
  })
  await demoWork(page)
  const other = await context.newPage()
  await demoWork(other)
  await watchRootVisibility(page)
  await page.evaluate(() => { window.holdNotifications = true })
  await changeVisibility(page, 'hidden')
  await enter(other)
  await expect.poll(() => page.evaluate(() => window.missedStudentModeNotifications)).toBeGreaterThan(0)
  await expect(page.locator('[data-page="work"]')).toBeVisible()

  const readsWhileHidden = await page.evaluate(() => window.studentModeReads)
  await changeVisibility(page, 'visible', true)
  expect(await page.evaluate(() => window.studentModeReads)).toBe(readsWhileHidden)
  await changeVisibility(page, 'visible')

  await noTeacher(page)
  expect(await page.evaluate(() => window.rootVisibilityChanges)).toEqual([])
})
