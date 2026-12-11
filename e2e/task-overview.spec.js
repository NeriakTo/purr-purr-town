import process from 'node:process'
import { Buffer } from 'node:buffer'
import ExcelJS from 'exceljs'
import { expect, test } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { saveTestPin } from './pin-fixture.js'

const ENTRY = '[data-ppt-function="tasks"]'
const VOLATILE_TEXT = /檢視所有任務的完成狀況|按座號排|寫座號，不寫姓名|作廢時的數字|先選一種才能作廢/
const rootOf = page => page.getByRole('dialog', { name: '任務總覽', exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const taskCard = (root, title = '測試作業01') => root.locator('[data-task-overview-card]').filter({ hasText: title })
const snapshot = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const taskId = 'overview-task'
const voidedId = 'overview-voided'
const correctionId = 'overview-correction'
const date = '2026-11-30'
const taskRow = (id, fields) => ({
  entity: 'task', key: { task_id: id }, rev: 1,
  value: { title: '測試作業01', task_type: '作業', due_on: date, published_on: '2026-11-29', voided: false, ...fields },
})
const submissionRow = (seat, status, fields = {}) => ({
  entity: 'submission', key: { task_id: taskId, student_id: studentIdOf(seat) }, rev: 1,
  value: { status, assignment_active: true, ...fields },
})
const correctionRow = (id, seat, status, round) => ({
  entity: 'correction', key: { correction_id: id }, rev: 1,
  value: { task_id: taskId, student_id: studentIdOf(seat), status, round, due_on: null, note: null },
})
const rows = [
  taskRow(taskId),
  taskRow(voidedId, { title: '測試作業02', voided: true }),
  taskRow('overview-exam', { title: '測試考試01', task_type: '考試', due_on: '2026-12-01' }),
  submissionRow(1, 'pending'), submissionRow(3, 'missing'), submissionRow(4, 'late'),
  submissionRow(5, 'leave'), submissionRow(6, 'exempt'), submissionRow(7, 'makeup'),
  submissionRow(8, 'on_time'), submissionRow(9, 'pending', { assignment_active: false }),
  correctionRow(correctionId, 1, 'required', 2), correctionRow('overview-ended', 1, 'confirmed', 1),
]

async function enter(page, { width = 1180, section = 'work', demo = false, connected = false, legacy = false } = {}) {
  const origin = new URL(page.url() === 'about:blank'
    ? 'http://127.0.0.1:' + process.env.PPT_E2E_WEB_PORT
    : page.url())
  expect(origin.hostname).toBe('127.0.0.1')
  await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
  await page.goto(demo ? './?demo=1&scenario=task-overview' : './')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  if (!demo) {
    await page.evaluate(async ({ rows, connected, legacy, taskId, studentId }) => {
      const { demoClass, board } = window.__pptTest
      await demoClass.enter()
      await board.loadConfirmed({ rows, ...(connected ? { token: 'a'.repeat(64) } : {}),
        ...(legacy ? { legacyEffects: [{ effect_id: 'overview-effect', task_id: taskId, student_id: studentId,
          status: 'legacy_unresolved' }] } : {}),
      })
    }, { rows, connected, legacy, taskId, studentId: studentIdOf(1) })
  }
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(section => window.__pptTest.shell.navigate(section), section)
}

async function open(page, selector = ENTRY) {
  if (page.viewportSize()?.width === 390 && selector === ENTRY) {
    await revealWorkFunctions(page)
    await page.locator(selector + ':visible').click()
  } else await page.locator(selector).click()
  const root = rootOf(page)
  await expect(root.getByRole('tab', { name: '作業', exact: true })).toBeVisible({ timeout: 1500 })
  return root
}

async function expand(root, title) {
  const card = taskCard(root, title)
  await button(card, '展開').click()
  return card
}

async function batch(card) {
  await button(card, '批次操作').click()
  return card.getByRole('checkbox')
}

async function voidDialog(root, card) {
  await button(card, '作廢').click()
  const confirm = root.page().getByRole('alertdialog', { name: '作廢' })
  await expect(confirm).toBeVisible()
  return confirm
}

for (const [name, width, section, selector] of [
  ['工作頁首', 1180, 'work', ENTRY],
  ['地圖設施', 1180, 'map', ENTRY],
  ['地圖清單', 390, 'map', '[data-ppt-map-list-function="tasks"]'],
]) {
  test(name + '開真內容、M 級、關閉還焦及零水平溢出', async ({ page }) => {
    await enter(page, { width, section })
    const root = await open(page, selector)
    await expect(root).toHaveClass(/ppt-dialog--m\b/)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(button(root, '關閉')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(root.locator(':focus')).toBeVisible()
    await page.keyboard.press('Shift+Tab')
    await expect(button(root, '關閉')).toBeFocused()
    expect(await root.evaluate(dialog =>
      [document.documentElement.scrollWidth - document.documentElement.clientWidth, dialog.scrollWidth - dialog.clientWidth]))
      .toEqual([0, 0])
    await page.keyboard.press('Escape')
    await expect(root).toHaveCount(0)
    await expect(page.locator(selector)).toBeFocused()
  })
}

test('方向鍵、分類、依學生唯讀、切到截止日', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const work = root.getByRole('tab', { name: '作業', exact: true })
  const correction = root.getByRole('tab', { name: '訂正', exact: true })
  await work.focus()
  await page.keyboard.press('End')
  await expect(correction).toBeFocused()
  await expect(correction).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Home')
  await expect(work).toBeFocused()
  await button(root, '依學生').click()
  await expect(root.getByText('測試01', { exact: true })).toBeVisible()
  await expect(button(root, '批次操作')).toHaveCount(0)
  await button(root, '依作業').click()
  await button(root, '考試 1').click()
  await expect(taskCard(root)).toHaveCount(0)
  const card = await expand(root, '測試考試01')
  await expect(card.getByText(/建立/)).toBeVisible()
  await button(card, '前往該日期').click()
  await expect(root).toHaveCount(0)
  await expect(page.locator('.ppt-today-card__name', { hasText: '測試考試01' })).toBeVisible()
})

test('單人改準時後改回待收，真缺列用零版，原列尾筆用 after_op', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const card = await expand(root)
  await button(card, /測試02/).click()
  await expect(root.getByText('待送 1', { exact: true })).toBeVisible()
  await button(card, /測試02/).click()
  const { queue } = await snapshot(page)
  expect(queue).toMatchObject([
    { type: 'submission.set_status', expect: { rev: 0 },
      payload: { task_id: taskId, student_id: studentIdOf(2), status: 'on_time' } },
    { type: 'submission.set_status', expect: { after_op: queue[0].op_id },
      payload: { task_id: taskId, student_id: studentIdOf(2), status: 'pending' } },
  ])
})

for (const [status, title] of [
  ['on_time', '準時'], ['late', '遲交'], ['missing', '缺交'], ['leave', '請假'], ['exempt', '免交'], ['makeup', '補交'],
]) {
  test('批次逐人提交 ' + title, async ({ page }) => {
    await enter(page)
    const root = await open(page)
    const card = await expand(root)
    const choices = await batch(card)
    await button(root, '全選').click()
    expect(await choices.evaluateAll(items => items.filter(item => item.checked).length)).toBeGreaterThan(0)
    await button(root, '取消全選').click()
    expect(await choices.evaluateAll(items => items.filter(item => item.checked).length)).toBe(0)
    await card.getByRole('checkbox', { name: /測試01/ }).check()
    await card.getByRole('checkbox', { name: /測試02/ }).check()
    await expect(card.getByRole('checkbox', { name: /測試09/ })).toHaveCount(0)
    await button(root, title).click()
    await expect.poll(async () => (await snapshot(page)).queue.length).toBe(2)
    const { queue } = await snapshot(page)
    expect(queue.map(op => [op.type, op.payload, op.expect])).toEqual([
      ['submission.set_status', { task_id: taskId, student_id: studentIdOf(1), status }, { rev: 1 }],
      ['submission.set_status', { task_id: taskId, student_id: studentIdOf(2), status }, { rev: 0 }],
    ])
  })
}

test('舊扣分阻擋只作用於一列，補交仍可送', async ({ page }) => {
  await enter(page, { legacy: true })
  const root = await open(page)
  const card = await expand(root)
  await batch(card)
  await card.getByRole('checkbox', { name: /測試01/ }).check()
  await card.getByRole('checkbox', { name: /測試02/ }).check()
  await button(root, '遲交').click()
  await expect(root.getByText('這筆舊紀錄的扣分還沒裁決。')).toBeVisible()
  expect((await snapshot(page)).queue.map(op => op.payload.student_id)).toEqual([studentIdOf(2)])
  await batch(card)
  await card.getByRole('checkbox', { name: /測試01/ }).check()
  await button(root, '補交').click()
  await expect.poll(async () => (await snapshot(page)).queue.at(-1)?.payload.status).toBe('makeup')
})

test('巢狀作廢無預選、取消還焦；未送恢復放棄原筆', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const card = taskCard(root)
  let confirm = await voidDialog(root, card)
  await expect(button(confirm, '作廢')).toBeDisabled()
  await expect(confirm.getByRole('radio', { checked: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await expect(button(card, '作廢')).toBeFocused()
  expect((await snapshot(page)).queue).toEqual([])
  confirm = await voidDialog(root, card)
  await confirm.getByRole('radio', { name: '不退' }).check()
  await button(confirm, '作廢').click()
  await expect(root.getByText('作廢待送', { exact: true })).toBeVisible()
  const { queue } = await snapshot(page)
  expect(queue).toMatchObject([{ type: 'task.void', expect: { rev: 1 },
    payload: { task_id: taskId, reverse_effects: false } }])
  await button(root, '恢復').click()
  await expect.poll(async () => (await snapshot(page)).queue.map(op => [op.type, op.status]))
    .toEqual([['task.void', 'cancelling']])
})

test('既有作廢卡只在已作廢篩選，恢復送單列版本', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const card = taskCard(root, '測試作業02')
  await expect(card).toHaveCount(0)
  await button(root, '已作廢 1').click()
  await expect(card).toBeVisible()
  await expect(card.getByText(/作廢時的數字|已作廢\s+\d/)).toHaveCount(0)
  await button(card, '恢復').click()
  await expect.poll(async () => (await snapshot(page)).queue.length).toBe(1)
  expect((await snapshot(page)).queue).toMatchObject([
    { type: 'task.restore', payload: { task_id: voidedId }, expect: { rev: 1 } },
  ])
})

test('今日更多的真確認維持 S 級，作廢結果共用恢復', async ({ page }) => {
  await enter(page)
  await page.evaluate(taskId => window.__pptTest.today.setTaskFields({
    taskId, changes: { due_on: new Intl.DateTimeFormat('sv-SE').format(new Date()) },
  }), taskId)
  const task = page.locator('[data-ppt-task="' + taskId + '"]')
  await button(task, '更多').click()
  await page.getByRole('menuitem', { name: '作廢' }).click()
  const dialog = page.getByRole('dialog', { name: '作廢' })
  await expect(dialog).toHaveClass(/ppt-dialog--s\b/)
  await expect(dialog.getByRole('radio', { name: '照原金額退回' })).toBeVisible()
  await dialog.getByRole('radio', { name: '照原金額退回' }).check()
  await button(dialog, '作廢').click()
  await expect(page.getByText('作廢待送', { exact: true })).toBeVisible()
  expect((await snapshot(page)).queue).toMatchObject([
    { type: 'task.void', payload: { task_id: taskId, reverse_effects: true } },
  ])
  await button(page, '恢復').click()
  await expect.poll(async () => (await snapshot(page)).queue.map(op => [op.type, op.status]))
    .toEqual([['task.void', 'cancelling']])
})

test('訂正沿一輪送出、結束保留輪次，舊輪開護照', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  await root.getByRole('tab', { name: '訂正', exact: true }).click()
  await button(root, /測試01.*要訂正/).click()
  await button(root, '送出 1 人').click()
  await expect.poll(async () => (await snapshot(page)).queue.length).toBe(1)
  expect((await snapshot(page)).queue).toMatchObject([
    { type: 'correction.confirm', payload: { correction_id: correctionId }, expect: { rev: 1 } },
  ])
  await button(root, /^已結束/).click()
  await expect(root.getByText('第 1 輪')).toBeVisible()
  await button(root, '1 號 測試01').click()
  await expect(page.getByRole('dialog', { name: /測試01/ })).toBeVisible()
})

test('已鎖班仍可操作且離班關巢狀框', async ({ page }) => {
  await enter(page, { demo: true })
  await saveTestPin(page)
  await button(page.locator('.ppt-work-topbar'), '已解鎖').click()
  const root = await open(page)
  const card = root.locator('[data-task-overview-card]').filter({ has: button(page, '作廢') }).first()
  await voidDialog(root, card)
  await page.evaluate(() => window.__pptTest.studentMode.selectClass(null))
  await expect(root).toHaveCount(0)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  expect((await snapshot(page)).queue).toEqual([])
})

test('班未建成仍可篩選、展開和匯出', async ({ page }) => {
  await enter(page)
  await page.evaluate(scope => window.__pptTest.studentMode.setClassState({ notCreated: true }, scope), DEMO_SCOPE)
  const root = await open(page)
  const card = await expand(root)
  await expect(root.getByText('這個班沒有建成，不能再記')).toBeVisible()
  await expect(button(card, '批次操作')).toBeDisabled()
  await expect(button(card, '作廢')).toBeDisabled()
  await expect(button(card, '匯出')).toBeEnabled()
})

test('Excel 保持文字型別與確認狀態，待送只在畫面', async ({ page }) => {
  await enter(page)
  await page.evaluate(({ id, student }) => window.__pptTest.workPage.setSubmissionStatus({
    taskId: id, studentId: student, status: 'on_time',
  }), { id: taskId, student: studentIdOf(1) })
  const root = await open(page)
  const card = await expand(root)
  await expect(card.getByText('待送', { exact: true })).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent('download'), button(card, '匯出').click()])
  expect(download.suggestedFilename()).toContain('測試班')
  expect(download.suggestedFilename()).toContain(date)
  const workbook = new ExcelJS.Workbook()
  const failure = await download.failure()
  if (failure === 'canceled' && process.env.PPT_WEALTH_BLOB_PROOF === '1') {
    test.info().annotations.push({ type: 'T112-SKIP', description: 'Chromium 寫檔取消，讀同一下載事件的 Blob。' })
    const bytes = await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], download.url())
    await workbook.xlsx.load(Buffer.from(bytes))
  } else {
    expect(failure).toBeNull()
    await workbook.xlsx.readFile(await download.path())
  }
  const sheet = workbook.worksheets[0]
  expect(sheet.getRow(3).values.slice(1)).toEqual(['座號', '姓名', '繳交狀態', '訂正'])
  expect(sheet.getRow(4).values.slice(1)).toEqual([1, '測試01', '待收', '第 2 輪 要訂正'])
  expect(sheet.getRows(4, 9).map(row => row.getCell(3).value)).toEqual(
    ['待收', '待收', '缺交', '遲交', '請假', '免交', '補交', '準時', '沒有這份作業'])
})

test('專用示範含作業、訂正及已作廢，重新載入留原待送與文字仍封閉', async ({ page }) => {
  await enter(page, { demo: true, width: 390 })
  let root = await open(page)
  await expect(button(root, /^已作廢 [1-9]/)).toBeVisible()
  await expect(root).not.toContainText(VOLATILE_TEXT)
  const card = root.locator('[data-task-overview-card]').first()
  await button(card, '展開').click()
  await button(card, '批次操作').click()
  await card.getByRole('checkbox').first().check()
  await button(root, '準時').click()
  await expect.poll(async () => (await snapshot(page)).queue.length).toBe(1)
  const [operation] = (await snapshot(page)).queue
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell))
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  root = await open(page)
  expect((await snapshot(page)).queue.map(op => op.op_id)).toEqual([operation.op_id])
  await root.getByRole('tab', { name: '訂正', exact: true }).click()
  await expect(button(root, /^已結束 [1-9]/)).toBeVisible()
  await expect(root).not.toContainText(VOLATILE_TEXT)
})

test('受控部分拒收只回退該列，保留成立與確定版本', async ({ page, context }) => {
  const origin = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(origin.hostname).toBe('127.0.0.1')
  const sent = []
  let current = rows
  let classSeq = 1
  const time = new Date().toISOString()
  await context.route(origin.origin + '/api/v2/**', async route => {
    const { pathname } = new URL(route.request().url())
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: time, ...json } })
    if (pathname.endsWith('/read/classes')) return send({ classes: [] })
    if (pathname.endsWith('/read/state') || pathname.endsWith('/read/changes')) {
      const full = pathname.endsWith('/state')
      return send({
        class_id: DEMO_SCOPE.classId, class_seq: classSeq, rows: [...DEMO_ROWS, ...current],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { operations: { items: [], next: null }, transactions: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, operations: [], transactions: [] }),
      })
    }
    if (!pathname.endsWith('/ops')) return route.abort()
    sent.push(...body.ops)
    const receipts = body.ops.map(op => {
      const valid = op.payload.student_id === studentIdOf(1)
      const base = submissionRow(1, 'pending')
      const change = { ...base, value: { ...base.value, status: op.payload.status }, rev: 2,
        prev_rev: 1, prev_value: base.value, last_op_id: op.op_id }
      if (valid) {
        classSeq++
        current = current.map(row => row === rows[3] ? change : row)
      }
      return { op_id: op.op_id, status: valid ? 'committed' : 'rejected', replayed: false,
        code: valid ? 'OK' : 'STALE_STATE', changes: valid ? [change] : [], class_seq: valid ? classSeq : null,
        warning: null, warnings: [], committed_at: valid ? time : null,
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
    })
    return send({ receipts, class_seq: classSeq })
  })
  await enter(page, { connected: true })
  const root = await open(page)
  const card = await expand(root)
  await batch(card)
  await card.getByRole('checkbox', { name: /測試01/ }).check()
  await card.getByRole('checkbox', { name: /測試02/ }).check()
  await button(root, '準時').click()
  await expect(root.getByText('有變更未送成。')).toBeVisible()
  await expect(root.getByText('已成立 1 筆', { exact: true })).toBeVisible()
  expect(sent.map(op => op.expect)).toEqual([{ rev: 1 }, { rev: 0 }])
  const data = await snapshot(page)
  expect(data.queue).toHaveLength(0)
  expect(data.attention).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'STALE_STATE' })]))
})

test('復原尚未送出的狀態，保留原編號走放棄流程', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const card = await expand(root)
  await button(card, /測試01/).click()
  await expect(root.getByText('待送 1', { exact: true })).toBeVisible()
  const [operation] = (await snapshot(page)).queue
  await button(root, '復原').click()
  await expect.poll(async () => (await snapshot(page)).queue.map(op => [op.op_id, op.status]))
    .toEqual([[operation.op_id, 'cancelling']])
})

test('記訂正沿現行表單，空期限、無備註提示且原輪不可重開', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  await button(taskCard(root), '要訂正').click()
  const form = page.getByRole('dialog', { name: '標記要訂正' })
  await expect(form.getByLabel('期限（選填）')).toHaveValue('')
  expect(await form.getByLabel('備註（選填）').getAttribute('placeholder')).toBeNull()
  await expect(button(form, /測試01/)).toBeDisabled()
  await button(form, '反向全選').click()
  await button(form, /測試02/).click()
  await button(form, '送出 1 人').click()
  await expect.poll(async () => (await snapshot(page)).queue.length).toBe(1)
  expect((await snapshot(page)).queue[0]).toMatchObject({
    type: 'correction.require', payload: { task_id: taskId, student_id: studentIdOf(2) },
  })
})

test('作廢確認開啟後作業版本變更，舊草稿不得入列', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const modal = await voidDialog(root, taskCard(root))
  await modal.getByRole('radio', { name: '照原金額退回' }).check()
  await page.evaluate(id => window.__pptTest.today.setTaskFields({
    taskId: id, changes: { title: '測試作業改版' },
  }), taskId)
  await button(modal, '作廢').click()
  await expect(modal.getByText('資料已變更，請重新確認。')).toBeVisible()
  expect((await snapshot(page)).queue).toEqual([])
})

test('待送發布無確認任務，不提供下載', async ({ page }) => {
  await enter(page)
  await button(page, '發布新任務').click()
  await page.getByRole('textbox', { name: '任務名稱' }).fill('待送作業')
  await button(page, '發布').click()
  const root = await open(page)
  const card = taskCard(root, '待送作業')
  await expect(card).toBeVisible()
  await expect(button(card, '匯出')).toBeDisabled()
})

const otherScope = { ...DEMO_SCOPE, classId: 'overview-other-class' }
const restoreIntents = page => page.evaluate(scope =>
  window.__pptTest.taskOverview.readRestoreIntents(scope), DEMO_SCOPE)
const applyReceipt = (page, receipt) => page.evaluate(({ scope, receipt }) =>
  window.__pptTest.taskOverview.applyReceipt(scope, receipt), { scope: DEMO_SCOPE, receipt })
const confirmedTask = async page => (await snapshot(page)).rows.find(row =>
  row.entity === 'task' && row.key.task_id === taskId)

async function controlledServer(context, settlement = 'committed') {
  const origin = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(origin.hostname).toBe('127.0.0.1')
  const voidReply = Promise.withResolvers()
  const restoreReply = Promise.withResolvers()
  const sent = []
  const cancellations = []
  const time = new Date().toISOString()
  let current = rows[0]
  let classSeq = 1
  const baseClass = DEMO_ROWS.find(row => row.entity === 'class')
  const otherClass = {
    ...baseClass,
    key: { class_id: otherScope.classId },
    value: { ...baseClass.value, name: '測試班02' },
  }
  const receipt = (opId, status, changes = []) => ({
    op_id: opId, status, replayed: false,
    code: { committed: 'OK', rejected: 'STALE_STATE', cancelled: 'OP_CANCELLED' }[status],
    changes, class_seq: status === 'committed' ? 2 : null,
    warning: null, warnings: [], committed_at: status === 'committed' ? time : null,
    result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
  })
  const change = (prior, opId, fields) => ({
    ...prior, prev_rev: prior.rev, rev: prior.rev + 1, prev_value: prior.value,
    last_op_id: opId, value: { ...prior.value, ...fields },
  })

  await context.route(origin.origin + '/api/v2/**', async route => {
    const { pathname } = new URL(route.request().url())
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: time, ...json } })
    if (pathname.endsWith('/read/classes')) return send({ classes: [] })
    if (pathname.endsWith('/read/state') || pathname.endsWith('/read/changes')) {
      const full = pathname.endsWith('/state')
      const otherClassRead = body.class_id === otherScope.classId
      return send({
        class_id: body.class_id, class_seq: otherClassRead ? 1 : classSeq,
        rows: otherClassRead ? [otherClass] : [...DEMO_ROWS, current, ...rows.slice(1)],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { operations: { items: [], next: null }, transactions: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, operations: [], transactions: [] }),
      })
    }
    if (pathname.endsWith('/ops/cancel')) {
      cancellations.push(body)
      const original = change(rows[0], body.op_id, { voided: true })
      if (settlement === 'committed' && classSeq === 1) {
        current = original
        classSeq = 2
      }
      return send({
        receipt: receipt(body.op_id, settlement, settlement === 'committed' ? [original] : []),
        class_seq: classSeq,
      })
    }
    if (!pathname.endsWith('/ops')) return route.abort()
    sent.push(...body.ops.map(op => ({ ...op, class_id: body.class_id })))
    const [operation] = body.ops
    if (operation.type === 'task.void') {
      await voidReply.promise
      return route.abort('failed')
    }
    if (operation.type !== 'task.restore') return route.abort()
    await restoreReply.promise
    current = change(current, operation.op_id, { voided: false })
    classSeq++
    return send({
      receipts: [{ ...receipt(operation.op_id, 'committed', [current]), class_seq: classSeq }],
      class_seq: classSeq,
    })
  })
  return {
    sent, cancellations, otherClass, voidReply, restoreReply,
    laterEdit(opId) {
      const original = change(rows[0], opId, { voided: true })
      current = change(original, 'overview-other-edit', { title: '測試作業03' })
      classSeq = 3
      return [receipt(opId, 'committed', [original]),
        { ...receipt(current.last_op_id, 'committed', [current]), class_seq: classSeq }]
    },
  }
}

async function closeWithRestoreIntent(page, server) {
  await enter(page, { connected: true })
  const root = await open(page)
  const confirm = await voidDialog(root, taskCard(root))
  await confirm.getByRole('radio', { name: '不退', exact: true }).check()
  await button(confirm, '作廢').click()
  await expect.poll(() => server.sent.map(op => op.type)).toEqual(['task.void'])
  const [original] = server.sent
  await expect(root.getByText('作廢待送', { exact: true })).toBeVisible()
  await button(root.locator('.ppt-task-overview__result'), '恢復').click()
  await expect.poll(async () => (await snapshot(page)).queue.map(op => [op.op_id, op.status]))
    .toEqual([[original.op_id, 'cancelling']])
  await button(root, '關閉').click()
  await expect(root).toHaveCount(0)
  return original.op_id
}

test('關窗後原作廢成立，只入列一筆恢復並使用成立版號', async ({ page, context }) => {
  const server = await controlledServer(context)
  try {
    const opId = await closeWithRestoreIntent(page, server)
    server.voidReply.resolve()
    await expect.poll(() => server.sent.map(op => op.type)).toEqual(['task.void', 'task.restore'])
    const [, restore] = server.sent
    const applied = await confirmedTask(page)
    expect(applied).toMatchObject({ rev: 2, last_op_id: opId, value: { voided: true } })
    expect(restore).toMatchObject({ class_id: DEMO_SCOPE.classId, payload: { task_id: taskId },
      expect: { rev: applied.rev } })
    expect((await snapshot(page)).queue.map(op => op.op_id)).toEqual([restore.op_id])
    await expect.poll(() => restoreIntents(page)).toEqual({})
    server.restoreReply.resolve()
    await expect.poll(async () => (await snapshot(page)).queue).toEqual([])
    const root = await open(page)
    await expect(taskCard(root)).toBeVisible()
    expect(server.sent.map(op => op.type)).toEqual(['task.void', 'task.restore'])
  } finally {
    server.voidReply.resolve()
    server.restoreReply.resolve()
  }
})

for (const [settlement, label] of [['rejected', '原作廢遭拒'], ['cancelled', '放棄原作廢成功']]) {
  test(label + '後清除關窗恢復意圖，零入列恢復', async ({ page, context }) => {
    const server = await controlledServer(context, settlement)
    try {
      const opId = await closeWithRestoreIntent(page, server)
      const recorded = await restoreIntents(page)
      server.voidReply.resolve()
      await expect.poll(async () => (await snapshot(page)).queue).toEqual([])
      expect(server.cancellations).toEqual([{ class_id: DEMO_SCOPE.classId, op_id: opId }])
      expect((await snapshot(page)).attention.map(item => item.code))
        .toEqual(settlement === 'rejected' ? ['STALE_STATE'] : [])
      expect(await confirmedTask(page)).toMatchObject({ rev: 1, value: { voided: false } })
      await expect.poll(async () => [recorded, await restoreIntents(page)]).toEqual([{ [opId]: taskId }, {}])
      expect(server.sent.map(op => op.type)).toEqual(['task.void'])
    } finally {
      server.voidReply.resolve()
      server.restoreReply.resolve()
    }
  })
}

test('原作廢之後已有其他操作改列，清除意圖且零入列恢復', async ({ page, context }) => {
  const server = await controlledServer(context)
  try {
    const opId = await closeWithRestoreIntent(page, server)
    const recorded = await restoreIntents(page)
    for (const receipt of server.laterEdit(opId)) await applyReceipt(page, receipt)
    server.voidReply.resolve()
    await expect.poll(async () => (await snapshot(page)).queue).toEqual([])
    expect(await confirmedTask(page)).toMatchObject({
      rev: 3, last_op_id: 'overview-other-edit', value: { title: '測試作業03', voided: true },
    })
    await expect.poll(async () => [recorded, await restoreIntents(page)]).toEqual([{ [opId]: taskId }, {}])
    expect(server.sent.map(op => op.type)).toEqual(['task.void'])
  } finally {
    server.voidReply.resolve()
    server.restoreReply.resolve()
  }
})

test('換班時保留原班恢復意圖，切回原班才入列', async ({ page, context }) => {
  const server = await controlledServer(context)
  try {
    const opId = await closeWithRestoreIntent(page, server)
    await page.evaluate(({ scope, row }) => {
      const { board } = window.__pptTest
      return board.loadConfirmed({ scope, rows: [row] }).then(() => board.enterScope(scope))
    }, { scope: otherScope, row: server.otherClass })
    await expect(page.locator('.ppt-class-name')).toHaveText('測試班02')
    server.voidReply.resolve()
    await expect.poll(async () => (await snapshot(page)).queue).toEqual([])
    expect(await confirmedTask(page)).toMatchObject({ rev: 2, last_op_id: opId, value: { voided: true } })
    expect(await restoreIntents(page)).toEqual({ [opId]: taskId })
    expect(await page.evaluate(async scope => (await window.__pptTest.studentMode.inspect(scope)).queue,
      otherScope)).toEqual([])
    expect(server.sent.map(op => op.type)).toEqual(['task.void'])
    await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
    await expect.poll(() => server.sent.map(op => op.type)).toEqual(['task.void', 'task.restore'])
    expect(server.sent[1]).toMatchObject({ class_id: DEMO_SCOPE.classId, expect: { rev: 2 } })
    await expect.poll(() => restoreIntents(page)).toEqual({})
    server.restoreReply.resolve()
    await expect.poll(async () => (await snapshot(page)).queue).toEqual([])
  } finally {
    server.voidReply.resolve()
    server.restoreReply.resolve()
  }
})

test('版本不全任務有標題與期限仍可查閱，停用寫入和匯出，無標題列隱藏', async ({ page }) => {
  await enter(page)
  const titled = taskRow('overview-old-titled', { title: '測試作業04' })
  const untitled = taskRow('overview-old-untitled', { title: null })
  await applyReceipt(page, { status: 'committed', class_seq: 2,
    changes: [titled, untitled].map(row => ({ ...row, prev_rev: 2, rev: 3 })) })
  const saved = (await snapshot(page)).rows.filter(row => [titled.key.task_id, untitled.key.task_id].includes(row.key.task_id))
  expect(saved.map(row => row.incomplete)).toEqual([true, true])

  const root = await open(page)
  const card = root.getByRole('article', { name: '測試作業04', exact: true })
  await expect(card).toBeVisible()
  await expect(card.getByText('截止 11/30', { exact: true })).toBeVisible()
  await button(card, '展開').click()
  for (const action of [/測試01/, '批次操作', '作廢', '要訂正', '匯出']) {
    await expect(button(card, action)).toBeDisabled()
  }
  await expect(root.locator('[data-task-overview-card="overview-old-untitled"]')).toHaveCount(0)
})
import { revealWorkFunctions } from './work-menu-fixture.js'

test.describe('空座號的總覽訂正逾期列', () => {
  test.use({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

  test('總覽逾期仍列出空座號學生，有座號照舊', async ({ page }) => {
    const { enterCorrectionCheckin } = await import('./correction-checkin-fixture.js')
    const sample = await enterCorrectionCheckin(page)
    const overdue = [3, 7].map(number => {
      const row = correctionRow('synthetic-overdue-' + number, number, 'required', 1)
      return { ...row, value: { ...row.value, task_id: sample.taskId, overdue_on: '2026-12-10' } }
    })
    await page.evaluate(async overdue => {
      const { plaza, board } = window.__pptTest
      await plaza.updateStudent(7, { seat_number: null })
      await board.loadConfirmed({ rows: overdue })
    }, overdue)
    const root = await open(page)
    await root.getByRole('tab', { name: '訂正', exact: true }).click()
    const labels = root.locator('.ppt-task-overview__corrections > div > small')
    await expect(labels).toHaveText(['3 號 測試03 · 逾期', '測試07 · 逾期'])
  })
})

test.describe('總覽訂正逾期逐人分行', () => {
  test.use({ deviceScaleFactor: 1, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

  for (const [width, height] of [[1920, 1080], [1180, 820]]) {
    test(width + ' 寬兩位逾期學生分行、切齊並保留順序與文字', async ({ page }, info) => {
      const { enterCorrectionCheckin } = await import('./correction-checkin-fixture.js')
      const { measureVoidNotice, nameSyntheticClassAndGroups } = await import('./void-notice-measure.js')
      await page.setViewportSize({ width, height })
      const { taskId: sampleTaskId } = await enterCorrectionCheckin(page)
      await nameSyntheticClassAndGroups(page)
      const overdue = [3, 7].map(number => {
        const row = correctionRow('synthetic-overdue-' + number, number, 'required', 1)
        return { ...row, value: { ...row.value, task_id: sampleTaskId, overdue_on: '2026-12-10' } }
      })
      await page.evaluate(async rows => {
        const { plaza, board } = window.__pptTest
        await plaza.updateStudent(7, { seat_number: null })
        await board.loadConfirmed({ rows })
      }, overdue)
      const root = await open(page)
      await root.getByRole('tab', { name: '訂正', exact: true }).click()
      const group = root.locator('.ppt-task-overview__corrections > div')
      const labels = group.locator(':scope > small')
      const names = ['3 號 測試03 · 逾期', '測試07 · 逾期']
      await expect(labels).toHaveText(names)
      const layout = await labels.evaluateAll(nodes => nodes.map(node => {
        const { top, bottom, left } = node.getBoundingClientRect()
        return { top, bottom, left }
      }))
      expect(layout[1].top).toBeGreaterThanOrEqual(layout[0].bottom)
      expect(layout[1].left).toBe(layout[0].left)
      const lines = (await group.innerText()).split('\n').slice(-2)
      expect(lines).toEqual(names)
      await measureVoidNotice(page, info, '總覽訂正逾期', root, { overdue: { layout, lines } })
    })
  }
})
