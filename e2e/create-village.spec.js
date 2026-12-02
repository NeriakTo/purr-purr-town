import { expect, test } from '@playwright/test'
import { active, back, boot, button, cardButton, intercept, loginButton, origins, photo, readLogin, signIn, storage } from './teacher-entry-fixture.js'
import { pinHeader } from './pin-fixture.js'

test.use({ reducedMotion: 'reduce' })

const createButton = page => button(page, '＋ 建立新村莊')
const form = page => page.getByRole('dialog', { name: '建立新村莊' })
const field = (page, name) => form(page).getByLabel(name, { exact: true })
const card = (page, name) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
const queue = async page => (await storage(page, 'queuedOps', 'getAll')).sort((a, b) => a.client_seq - b.client_seq)
const submit = page => button(form(page), '建立村莊')

function setBrowserOffline() {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
  window.dispatchEvent(new Event('offline'))
}

async function goOffline(page) {
  await page.route(origins().api.origin + '/api/v2/**', route => route.abort('internetdisconnected'))
  await page.addInitScript(setBrowserOffline)
  await page.evaluate(setBrowserOffline)
}

async function publish(page, name) {
  await button(page, '發布新任務').click()
  const task = page.locator('.ppt-today-form')
  await task.getByLabel('任務名稱', { exact: true }).fill(name)
  await task.getByLabel('截止日', { exact: true }).fill('2026-12-02')
  await button(task, '發布').click()
  return task
}

async function fill(page, name, count = '1') {
  await createButton(page).click()
  await field(page, '班級名稱').fill(name)
  await field(page, '預設村民人數').fill(count)
}

async function openUncreatedVillage(page, { withTask = false } = {}) {
  let classId
  let studentIds
  await intercept(page.context(), async ({ route, path, body }) => {
    if (path.endsWith('/classes')) {
      await route.fulfill({ json: { classes: [] } })
      return true
    }
    if (!path.endsWith('/ops')) return false
    const [op] = body.ops
    expect(op.type).toBe('class.create')
    classId = body.class_id
    studentIds = op.payload.student_ids
    await route.fulfill({ json: { class_seq: null, server_time: new Date().toISOString(),
      receipts: [{ op_id: op.op_id, status: 'rejected', code: 'SCOPE_FORBIDDEN', class_seq: null,
        committed_at: null, replayed: false, result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        changes: [], warnings: [] }],
    } })
    return true
  })
  await boot(page)
  await signIn(page)
  await expect(page.getByText('還沒有村莊')).toBeVisible()
  await fill(page, '測試班08', '2')
  await submit(page).click()
  await expect(card(page, '測試班08').getByText('沒有建成', { exact: true })).toBeVisible()
  expect(await queue(page)).toEqual([])
  await goOffline(page)
  const scope = { accountId: (await readLogin(page)).accountId, classId }
  let taskId
  if (withTask) {
    taskId = globalThis.crypto.randomUUID()
    const rows = [{
      entity: 'task', key: { task_id: taskId }, rev: 1,
      value: { title: '測試原作業08', task_type: '作業', published_on: '2026-12-02', due_on: '2026-12-02',
        semester: '115-1', voided: false },
    }, ...studentIds.map(student_id => ({
      entity: 'submission', key: { task_id: taskId, student_id }, rev: 1,
      value: { status: 'pending', assignment_active: true },
    }))]
    await page.evaluate(({ rows, scope }) => window.__pptTest.studentMode.writeRows(rows, scope), { rows, scope })
  }
  await cardButton(page, '測試班08').click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  return { scope, taskId }
}

test('未建成班的村民廣場保留原建班名冊', async ({ page }) => {
  await openUncreatedVillage(page)
  const plaza = page.locator('.ppt-plaza')
  await expect(plaza.locator('.ppt-plaza-unassigned__count')).toHaveText('2 人')
  await expect(plaza.getByText('1號村民', { exact: true })).toBeVisible()
  await expect(plaza.getByText('2號村民', { exact: true })).toBeVisible()
})

test('未建成班的指派對象保留原建班名冊', async ({ page }) => {
  await openUncreatedVillage(page)
  await button(page, '發布新任務').click()
  const task = page.locator('.ppt-today-form')
  await expect(task.getByText('全班 2 人', { exact: true })).toBeVisible()
  await button(task, '選部分').click()
  await expect(task.getByText('1號村民', { exact: true })).toBeVisible()
  await expect(task.getByText('2號村民', { exact: true })).toBeVisible()
})

test('未建成班的今日任務編輯會拒寫且保留原任務', async ({ page }) => {
  const { taskId } = await openUncreatedVillage(page, { withTask: true })
  const task = page.locator(`.ppt-today-card[data-ppt-task="${taskId}"]`)
  await button(task, '更多').click()
  await page.getByRole('menuitem', { name: '編輯', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '編輯', exact: true })
  await dialog.getByLabel('任務名稱', { exact: true }).fill('測試修改08')
  await button(dialog, '儲存變更').click()
  await expect(dialog.getByRole('alert')).toHaveText('這個班沒有建成，不能再記')
  await expect(task).toContainText('測試原作業08')
  expect(await queue(page)).toEqual([])
})

for (const width of [1180, 820, 390]) {
  test(`${width} 建班表單鍵盤回焦、驗證、一次提交與離線重整`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await intercept(page.context())
    await boot(page)
    await expect(loginButton(page)).toBeVisible()
    await expect(createButton(page)).toHaveCount(0)
    await signIn(page)
    await expect(cardButton(page, active.value.alias)).toBeVisible()
    await goOffline(page)
    await createButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(field(page, '學年度')).toBeFocused()
    await expect(field(page, '學年度')).toHaveValue('115')
    await expect(field(page, '班級名稱')).toHaveValue('')
    await expect(field(page, '村長姓名')).toHaveValue('測試01')
    await expect(field(page, '預設村民人數')).toHaveValue('25')
    await expect(form(page).getByText('離線中：建好先存在這台裝置，班級卡標尚未送出')).toBeVisible()
    await photo(page, '包8-表單-' + width)
    await page.keyboard.press('Tab')
    await expect(field(page, '班級名稱')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(field(page, '學年度')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(createButton(page)).toBeFocused()
    await createButton(page).click()
    await button(form(page), '取消').click()
    await expect(createButton(page)).toBeFocused()
    expect(await queue(page)).toEqual([])
    const count = width === 820 ? '50' : '1'
    await fill(page, '測試班08', count)
    await field(page, '村莊別名').fill(' 測試村08 ')
    for (const invalid of ['', '0', '51', '1.5', '測試01']) {
      await field(page, '預設村民人數').fill(invalid)
      await submit(page).click()
      await expect(field(page, '預設村民人數')).toBeFocused()
      expect(await queue(page)).toEqual([])
    }
    await field(page, '預設村民人數').fill(count)
    const login = await readLogin(page)
    await submit(page).evaluate(control => {
      const parent = control.form
      parent.requestSubmit()
      parent.requestSubmit()
      control.click()
    })
    await expect(form(page)).toHaveCount(0)
    await expect(createButton(page)).toBeFocused()
    await expect(card(page, '測試村08').getByText('尚未送出', { exact: true })).toBeVisible()
    await expect(card(page, '測試村08').getByText(count + ' 位村民')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(cardButton(page, '測試村08')).toBeFocused()
    const operations = await queue(page)
    expect(operations).toHaveLength(1)
    expect(operations[0]).toMatchObject({ type: 'class.create', client_seq: 1, payload: {
      name: '測試班08', alias: '測試村08', student_count: Number(count), teacher_name: '測試01',
    } })
    expect(new Set(operations[0].payload.student_ids).size).toBe(Number(count))
    expect(await readLogin(page)).toEqual(login)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await photo(page, '包8-尚未送出-' + width)
    await page.reload()
    await cardButton(page, '測試村08').click()
    await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  })
}

test('同帳來源失效時保留表單，可改成不帶入', async ({ page }) => {
  await intercept(page.context())
  await boot(page)
  await signIn(page)
  await expect(cardButton(page, active.value.alias)).toBeVisible()
  await fill(page, '測試班08')
  const source = field(page, '帶入既有村莊設定（選填）')
  await source.selectOption(active.class_id)
  await expect(form(page).getByText(/會帶走.*座位表版面/)).toBeVisible()
  await expect(form(page).getByText(/不帶.*座位上的學生/)).toBeVisible()
  const login = await readLogin(page)
  const state = await storage(page, 'classState', 'get', [login.accountId, active.class_id])
  await storage(page, 'classState', 'put', undefined, { ...state, listedOnServer: false })
  await submit(page).click()
  await expect(form(page).getByRole('alert')).toHaveText('這個村莊目前無法帶入，請重新選擇')
  await expect(field(page, '班級名稱')).toHaveValue('測試班08')
  await expect(source).toHaveValue('')
  expect(await queue(page)).toEqual([])
})

test('建班拒絕加成功空清單後，重整與離線仍可查閱', async ({ page }) => {
  const calls = await intercept(page.context(), async ({ route, path, body }) => {
    if (path.endsWith('/classes')) {
      await route.fulfill({ json: { classes: [] } })
      return true
    }
    if (path.endsWith('/ops')) {
      const [op] = body.ops
      await route.fulfill({ json: { class_seq: null, server_time: new Date().toISOString(),
        receipts: [{ op_id: op.op_id, status: 'rejected', code: 'SCOPE_FORBIDDEN', class_seq: null,
          committed_at: null, replayed: false, result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
          changes: [], warnings: [] }],
      } })
      return true
    }
    return false
  })
  await boot(page)
  await signIn(page)
  await expect(page.getByText('還沒有村莊')).toBeVisible()
  await fill(page, '測試班08')
  await submit(page).click()
  await expect(card(page, '測試班08').getByText('沒有建成', { exact: true })).toBeVisible()
  await expect(card(page, '測試班08').getByText('先停止新增，可以進去看與處理')).toBeVisible()
  expect(calls.filter(item => item.path.endsWith('/classes')).length).toBeGreaterThan(1)
  await expect(button(card(page, '測試班08'), '清除此班級本地資料')).toHaveCount(0)
  await photo(page, '包8-沒有建成')
  await goOffline(page)
  await page.reload()
  await cardButton(page, '測試班08').click()
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  expect(await queue(page)).toEqual([])
  const enter = button(page.locator('.ppt-map-topbar'), '進入小鎮')
  if (await enter.isVisible()) await enter.click()
  await expect(page.getByText('這個班沒有建成，不能再記')).toBeVisible()
  expect(await queue(page)).toEqual([])
  const menu = button(pinHeader(page), '功能選單')
  if (await menu.isVisible()) await menu.click()
  await button(pinHeader(page), '村莊設定').click()
  const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
  await expect(settings.getByText('這個班沒有建成，不能再記')).toBeVisible()
  const clear = button(settings, '清除此班級本地資料')
  const confirmation = page.getByRole('alertdialog', { name: '清除測試班08在這台裝置的資料？' })
  await clear.click()
  await button(confirmation, '取消').click()
  await expect(clear).toBeFocused()
  await clear.click()
  await photo(page, '包8-清除')
  await button(confirmation, '清除').click()
  await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeFocused()
  await expect(card(page, '測試班08')).toHaveCount(0)
})

test('示範返回選班可一次建成，重整可重入且後端零請求', async ({ page }) => {
  const calls = await intercept(page.context())
  await boot(page, '?demo=1')
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'map')
  await back(page).click()
  await fill(page, '測試班08')
  await submit(page).click()
  const created = card(page, '測試班08')
  await expect(created).toBeVisible()
  await expect.poll(async () => (await queue(page)).filter(op => op.type === 'class.create')).toEqual([])
  await expect(created.getByText('尚未送出')).toHaveCount(0)
  await page.reload()
  await back(page).click()
  await cardButton(page, '測試班08').click()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班08')
  expect(calls).toEqual([])
})

test('離線建班後可先發布與點收，復線依順序送出，另一裝置只見成立的班', async ({ page, browser }) => {
  let created
  let listed = false
  const bodies = []
  const serverTime = '2026-12-02T00:00:00.000Z'
  const routeClass = async ({ route, path, body }) => {
    if (path.endsWith('/classes')) {
      await route.fulfill({ json: { classes: listed ? [created] : [] } })
      return true
    }
    if (/\/read\/(state|changes)$/.test(path) && body.class_id === created?.class_id) {
      const rows = [{ entity: 'class', key: { class_id: created.class_id }, value: created.value, rev: 1 }]
      await route.fulfill({ json: { class_seq: 1, rows, legacy_effects: [], payroll: [], agent_batches: [],
        ...(path.endsWith('/state') ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, transactions: [], operations: [] }),
      } })
      return true
    }
    return false
  }
  await intercept(page.context(), async args => {
    const { route, path, body } = args
    if (!path.endsWith('/ops')) return routeClass(args)
    bodies.push(body)
    const { class_id, ops } = body
    if (ops[0].type === 'class.create') {
      created = { class_id, class_seq: 1, rev: 1, last_export_at: null, value: {
        name: ops[0].payload.name, school_year: ops[0].payload.school_year, teacher_name: ops[0].payload.teacher_name,
        status: 'active',
      } }
    }
    await route.fulfill({ json: { class_seq: bodies.length, server_time: serverTime,
      receipts: ops.map(({ op_id, type }, index) => ({ op_id, op_type: type, status: 'committed', code: 'OK',
        class_seq: bodies.length + index, committed_at: serverTime, replayed: false,
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] }, changes: [], warnings: [],
      })),
    } })
    return true
  })
  const other = await browser.newContext()
  try {
    await intercept(other, routeClass)
    const otherPage = await other.newPage()
    await boot(otherPage)
    await signIn(otherPage)
    await expect(otherPage.getByText('還沒有村莊')).toBeVisible()

    await boot(page)
    await signIn(page)
    await expect(page.getByText('還沒有村莊')).toBeVisible()
    await goOffline(page)
    await fill(page, '測試班08')
    await submit(page).click()
    await cardButton(page, '測試班08').click()
    await button(page.getByRole('banner'), '進入小鎮').click()
    await publish(page, '測試作業08')
    await page.locator('.ppt-today-card__body').filter({ hasText: '測試作業08' }).click()
    const [original] = await queue(page)
    await page.locator(`[data-checkin-student="${original.payload.student_ids[0]}"]`).getByRole('button', { name: /護照/ }).click()
    const checkin = page.locator('.ppt-passport-checkin')
    await checkin.getByRole('combobox', { name: '改狀態', exact: true }).selectOption('on_time')
    await button(checkin, '儲存狀態').click()
    await expect(checkin.getByRole('status')).toHaveText('待送')
    await expect.poll(async () => (await queue(page)).map(op => op.type)).toEqual(['class.create', 'task.create', 'submission.set_status'])
    expect(bodies).toEqual([])
    await otherPage.reload()
    await expect(otherPage.getByText('還沒有村莊')).toBeVisible()

    await page.unroute(origins().api.origin + '/api/v2/**')
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
      window.dispatchEvent(new Event('online'))
    })
    await expect.poll(() => bodies.flatMap(body => body.ops.map(op => op.type))).toEqual(['class.create', 'task.create', 'submission.set_status'])
    expect(bodies[0].ops).toHaveLength(1)
    expect(bodies[0].ops[0].op_id).toBe(original.op_id)
    expect(bodies[0].ops[0].payload.student_ids).toEqual(original.payload.student_ids)
    await expect(otherPage.getByText('還沒有村莊')).toBeVisible()
    listed = true
    await otherPage.reload()
    await expect(cardButton(otherPage, '測試班08')).toBeVisible()
  } finally {
    await other.close()
  }
})
