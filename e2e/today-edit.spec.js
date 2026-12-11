import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import process from 'node:process'
import { shownDate } from './date-field-fixture.js'
import { active, boot, button, cardButton, intercept, readLogin, signIn, storage } from './teacher-entry-fixture.js'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'

const title = '測試作業01'
const dialog = page => page.getByRole('dialog', { name: '編輯', exact: true })
const field = (page, name) => dialog(page).getByLabel(name, { exact: true })
const save = page => button(dialog(page), '儲存變更')
const card = (page, id) => page.locator('.ppt-today-card[data-ppt-task="' + id + '"]')
const more = (page, id) => card(page, id).getByRole('button', { name: '更多' })
const run = (page, group, method, ...args) =>
  page.evaluate(([name, method, args]) => window.__pptTest[name][method](...args), [group, method, args])
const inspect = page => run(page, 'studentMode', 'inspect', DEMO_SCOPE)

async function prepare(page, size = { width: 1180, height: 820 }, counts) {
  await page.setViewportSize(size)
  await boot(page)
  await run(page, 'demoClass', 'enter')
  await run(page, 'shell', 'navigate', 'work')
  const seed = await run(page, 'workPage', 'seedTodayTasks', [{ title, counts }])
  const taskId = seed.tasks[0].key.task_id
  await run(page, 'today', 'setTaskFields', { taskId, changes: { page_text: 'p.12' } })
  await expect(card(page, taskId)).toContainText(title + ' p.12')
  return { taskId, date: seed.date }
}

async function open(page, id, key = 'click') {
  const opener = more(page, id)
  if (key === 'click') await opener.click()
  else await opener.press(key)
  const entry = page.getByRole('menuitem', { name: '編輯', exact: true })
  if (key === 'click') await entry.click()
  else {
    await page.keyboard.press('ArrowDown')
    await expect(entry).toBeFocused()
    await page.keyboard.press(key)
  }
  await expect(field(page, '任務名稱')).toBeFocused()
}

for (const [width, key] of [[1180, 'click'], [820, 'Enter'], [390, 'Space']]) {
  test('編輯四欄、鍵盤與儲存（' + width + '）', async ({ page }, info) => {
    const { taskId, date } = await prepare(page, { width, height: width === 390 ? 450 : 820 })
    await run(page, 'today', 'setTaskTypes', ['考試'])
    await open(page, taskId, key)
    const box = dialog(page)
    expect(await box.locator('.ppt-today-form__label').allTextContents()).toEqual(['任務名稱', '任務類型', '頁碼', '截止日'])
    await expect(field(page, '任務名稱')).toHaveValue(title)
    await expect(field(page, '任務類型')).toHaveValue('作業')
    await expect(field(page, '任務類型').locator('option')).toHaveText(['作業', '考試'])
    await expect(field(page, '頁碼')).toHaveValue('p.12')
    await expect(field(page, '截止日')).toHaveValue(shownDate(date))
    await expect(box.getByText('指派對象')).toHaveCount(0)
    expect(await box.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await page.keyboard.press('Tab')
    await expect(field(page, '任務類型')).toBeFocused()
    expect(await field(page, '任務類型').evaluate(node => node.matches(':focus-visible'))).toBe(true)
    await page.keyboard.press('Shift+Tab')
    await expect(field(page, '任務名稱')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(box, '關閉')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(more(page, taskId)).toBeFocused()
    await open(page, taskId)
    await field(page, '任務名稱').fill(' ')
    await expect(save(page)).toBeDisabled()
    await field(page, '任務名稱').fill(title)
    await field(page, '截止日').fill('')
    await expect(save(page)).toBeDisabled()
    await field(page, '截止日').fill(date)
    await field(page, '任務名稱').fill('測試作業02')
    await field(page, '任務名稱').fill(title)
    await expect(save(page)).toBeDisabled()
    await button(box, '取消').click()
    await expect(more(page, taskId)).toBeFocused()
    expect((await inspect(page)).queue).toEqual([])
    await open(page, taskId)
    await button(box, '關閉').click()
    await expect(more(page, taskId)).toBeFocused()
    await open(page, taskId)
    await field(page, '頁碼').fill('')
    await save(page).scrollIntoViewIfNeeded()
    await expect(save(page)).toBeInViewport()
    expect((await save(page).boundingBox()).height).toBeGreaterThanOrEqual(44)
    const evidence = process.env.PPT_EDIT_SHOTS
    await page.screenshot({ path: evidence ? join(evidence, '編輯-' + width + '.png') : info.outputPath('編輯.png'), animations: 'disabled' })
    await box.locator('form').evaluate(form => {
      form.addEventListener('submit', () => form.requestSubmit(), { once: true })
    })
    await field(page, '任務名稱').press('Enter')
    await expect(box).toHaveCount(0)
    await expect(more(page, taskId)).toBeFocused()
    await expect(card(page, taskId).locator('.ppt-today-card__name')).toHaveText(title)
    const { queue } = await inspect(page)
    expect(queue).toHaveLength(1)
    expect(queue[0]).toMatchObject({ type: 'task.update', expect: { rev: 2 } })
    expect(queue[0].payload).toEqual({ task_id: taskId, page_text: null })
    expect(queue[0]).not.toHaveProperty('base_version')
  })
}

test('寫入回滾，重試可接續看見的投影並保留前次意圖', async ({ page }) => {
  const { taskId } = await prepare(page)
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'queuedTargets') {
        IDBObjectStore.prototype.put = put
        throw new DOMException('測試寫入失敗', 'QuotaExceededError')
      }
      return put.apply(this, args)
    }
  })
  await save(page).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('存不進這台裝置')
  await expect(field(page, '任務名稱')).toHaveValue('測試作業02')
  expect((await inspect(page)).queue).toEqual([])
  await save(page).click()
  await expect(card(page, taskId)).toContainText('測試作業02 p.12')
  await open(page, taskId)
  await field(page, '頁碼').fill('p.13')
  await save(page).click()
  await expect(card(page, taskId)).toContainText('測試作業02 p.13')
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(2)
  expect(queue[0].payload).toEqual({ task_id: taskId, title: '測試作業02' })
  expect(queue[1].payload).toEqual({ task_id: taskId, title: '測試作業02', page_text: 'p.13' })
  expect(queue[1].expect).toEqual({ after_op: queue[0].op_id })
})

test('兩頁舊窗保留輸入，重整保留原操作', async ({ page, context }) => {
  const { taskId } = await prepare(page)
  const other = await context.newPage()
  await boot(other)
  await run(other, 'studentMode', 'selectClass', DEMO_SCOPE)
  await run(other, 'shell', 'navigate', 'work')
  await open(page, taskId)
  await open(other, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  await field(other, '頁碼').fill('p.13')
  await save(page).click()
  await expect(card(other, taskId)).toContainText('測試作業02')
  await save(other).click()
  await expect(dialog(other).getByRole('alert')).toHaveText('班級資料已更新')
  await expect(field(other, '頁碼')).toHaveValue('p.13')
  const { queue } = await inspect(other)
  expect(queue).toHaveLength(1)
  await other.reload()
  await run(other, 'studentMode', 'selectClass', DEMO_SCOPE)
  await run(other, 'shell', 'navigate', 'work')
  await expect(card(other, taskId)).toContainText('測試作業02')
  expect((await inspect(other)).queue).toEqual(queue)
})

test('已知作廢使舊窗不能儲存', async ({ page }) => {
  const { taskId } = await prepare(page)
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  await run(page, 'today', 'pendTaskVoid', { taskId })
  await expect(card(page, taskId)).toHaveCount(0)
  await expect(save(page)).toBeDisabled()
  expect((await inspect(page)).queue.map(op => op.type)).toEqual(['task.void'])
})

test('失去原登入工作階段的舊編輯零入列', async ({ page }) => {
  const { taskId } = await prepare(page)
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  const login = await readLogin(page)
  await storage(page, 'localLogin', 'put', 'current', { ...login, workspaceId: '測試新會話' })
  await save(page).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('班級資料已更新')
  expect((await inspect(page)).queue).toEqual([])
})

test('點收更新現行名稱與部分指派摘要，移日停用原日', async ({ page }) => {
  const { taskId } = await prepare(page, undefined, { leave: 1, exempt: 1, inactive: 2 })
  await card(page, taskId).locator('.ppt-today-card__body').click()
  await expect(page.getByRole('heading', { name: '點收：測試作業01 p.12' })).toBeVisible()
  await expect(page.locator('.ppt-checkin')).toContainText('選了 23 人')
  await page.locator('.ppt-checkin-card__mark:not([aria-disabled="true"])').first().click()
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  await save(page).click()
  await expect(page.getByRole('heading', { name: '點收：測試作業02 p.12' })).toBeVisible()
  await open(page, taskId)
  await field(page, '截止日').fill('2026-12-04')
  await save(page).click()
  await expect(card(page, taskId)).toHaveCount(0)
  await expect(button(page, '發布新任務')).toBeFocused()
  await expect(button(page, '完成點收')).toBeDisabled()
  const { queue, rows } = await inspect(page)
  expect(queue.at(-1).payload).toEqual({ task_id: taskId, title: '測試作業02', due_on: '2026-12-04' })
  expect(rows.filter(row => row.entity === 'submission' && row.key.task_id === taskId)).toHaveLength(25)
})

test('單任務廣場顯示部分指派，名稱即時更新，移日回原欄', async ({ page, context }) => {
  const { taskId } = await prepare(page, undefined, { inactive: 2 })
  const { rows } = await inspect(page)
  await run(page, 'studentMode', 'writeRows', rows.filter(row => row.entity === 'submission' &&
    row.key.task_id === taskId && row.value.assignment_active).map(row => ({ ...row, rev: 2,
    value: { ...row.value, status: 'on_time' } })))
  await context.setOffline(true)
  await card(page, taskId).locator('.ppt-today-card__body').click()
  const plaza = page.locator('.ppt-plaza[data-task-overview]')
  await expect(plaza).toContainText('現況｜測試作業01 p.12')
  await expect(plaza).toContainText('選了 23 人')
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  await save(page).click()
  await expect(plaza).toContainText('現況｜測試作業02 p.12')
  await open(page, taskId)
  await field(page, '截止日').fill('2026-12-04')
  await save(page).click()
  await expect(plaza).toHaveCount(0)
  await expect(button(page, '發布新任務')).toBeFocused()
})

test('冷開示範編輯後重整保留，後端零請求', async ({ page, context }, info) => {
  const requests = await intercept(context)
  await boot(page, '?demo=1')
  await button(page.getByRole('banner'), '進入小鎮').click()
  const cold = page.locator('.ppt-today-card[data-ppt-task]').first()
  await expect(cold).toBeVisible()
  const taskId = await cold.getAttribute('data-ppt-task')
  const row = card(page, taskId)
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試示範編輯01')
  await save(page).click()
  await expect(row).toContainText('測試示範編輯01')
  await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('待送 1')
  await page.reload()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await expect(row).toContainText('測試示範編輯01')
  expect(requests).toEqual([])
  const evidence = process.env.PPT_EDIT_SHOTS
  await page.screenshot({ path: evidence ? join(evidence, '示範重整.png') : info.outputPath('示範重整.png') })
})

test('清除代次先提交時，未收到通知的舊編輯零入列', async ({ page }) => {
  const { taskId } = await prepare(page)
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  const key = [DEMO_SCOPE.accountId, DEMO_SCOPE.classId]
  const state = await storage(page, 'classState', 'get', key)
  await storage(page, 'classState', 'put', undefined, { ...state, accountId: key[0], classId: key[1], clearGeneration: 1 })
  await save(page).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('班級資料已更新')
  expect((await inspect(page)).queue).toEqual([])
})

test('純待送發布的編輯停用，保留原指派名單', async ({ page }) => {
  const { date } = await prepare(page)
  await button(page, '發布新任務').click()
  const publish = page.locator('.ppt-today-form')
  await publish.getByLabel('任務名稱', { exact: true }).fill('測試待送01')
  await publish.getByLabel('截止日', { exact: true }).fill(date)
  await button(publish, '發布').click()
  const queued = page.locator('.ppt-today-card').filter({ hasText: '測試待送01' })
  await queued.getByRole('button', { name: '更多' }).click()
  await expect(page.getByRole('menuitem', { name: '編輯' })).toBeDisabled()
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(1)
  expect(queue[0].payload.assignee_ids).toHaveLength(25)
})

const taskId = '測試任務編號'
const studentId = '測試學生編號'
const target = { entity: 'task', key: { task_id: taskId } }
const initial = { title, task_type: '作業', page_text: 'p.12', due_on: '2026-12-02',
  published_on: '2026-12-01', semester: '115-1', voided: false }

async function serverClass(page, context, receive, shouldLose = () => false) {
  const sent = []
  await intercept(context, async ({ route, path, body }) => {
    if (path.endsWith('/read/state')) {
      await route.fulfill({ json: {
        class_seq: 1, rows: [
          { entity: 'class', rev: 1, key: { class_id: active.class_id }, value: active.value },
          { ...target, rev: 1, value: initial },
          { entity: 'student', key: { student_id: studentId }, rev: 1, value: {
            name: '測試01', seat_number: 1, enrollment_status: 'enrolled',
          } },
          { entity: 'submission', key: { task_id: taskId, student_id: studentId }, rev: 1, value: {
            assignment_active: true, status: 'pending',
          } },
        ], legacy_effects: [], payroll: [], agent_batches: [],
        transactions: { items: [], next: null }, operations: { items: [], next: null },
      } })
      return true
    }
    if (!path.endsWith('/ops')) return false
    sent.push(...body.ops)
    if (shouldLose()) await route.abort('internetdisconnected')
    else await route.fulfill({ json: { server_time: committedAt, ...await receive(body.ops, sent.length) } })
    return true
  })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await expect(card(page, taskId)).toContainText(title)
  return sent
}

const head = page => page.locator('[data-sync-kind]')
const syncPanel = page => page.getByRole('dialog', { name: '連線與待送', exact: true })
const committedAt = '2026-12-02T00:00:00Z'
const receipt = (op, code = 'OK', current) => ({
  op_id: op.op_id, status: code === 'OK' ? 'committed' : 'rejected', code, replayed: false,
  class_seq: code === 'OK' ? 2 : null, committed_at: code === 'OK' ? committedAt : null,
  changes: code === 'OK' ? [{ ...target, prev_rev: 1, rev: 2, last_op_id: op.op_id,
    prev_value: { title, task_type: '作業', page_text: 'p.12', due_on: '2026-12-02' },
    value: Object.fromEntries(Object.entries(op.payload).filter(([key]) => key !== 'task_id')) }] : [],
  result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
  warnings: [], ...(current && { current }),
})

test('收據前投影改日，總覽顯示新資料，成立後確認列更新', async ({ page, context }) => {
  const gate = Promise.withResolvers()
  const sent = await serverClass(page, context, async ([op]) => {
    await gate.promise
    return { class_seq: 2, receipts: [receipt(op)] }
  })
  try {
    await open(page, taskId)
    await field(page, '任務名稱').fill('測試作業02')
    await field(page, '任務類型').selectOption('考試')
    await field(page, '頁碼').fill('p.13')
    await field(page, '截止日').fill('2026-12-04')
    await save(page).click()
    await expect(card(page, taskId)).toHaveCount(0)
    await expect(button(page, '發布新任務')).toBeFocused()
    await expect(head(page)).toHaveAccessibleName('待送 1')
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toMatchObject({ type: 'task.update', expect: { rev: 1 } })
    expect(sent[0].payload).toEqual({ task_id: taskId, title: '測試作業02', task_type: '考試',
      page_text: 'p.13', due_on: '2026-12-04' })
    expect(sent[0]).not.toHaveProperty('base_version')
    await button(page, '任務總覽').click()
    const overview = page.getByRole('dialog', { name: '任務總覽', exact: true })
    const item = overview.locator('[data-task-overview-card="' + taskId + '"]')
    await expect(item).toContainText('測試作業02 p.13')
    await expect(item).toContainText('考試')
    await expect(item).toContainText('待送')
    gate.resolve()
    await expect(item.getByText('待送', { exact: true })).toHaveCount(0)
    const rows = await storage(page, 'confirmedRows', 'getAll')
    expect(rows.find(row => row.entity === 'task')).toMatchObject({ rev: 2, value: {
      ...initial, title: '測試作業02', task_type: '考試', page_text: 'p.13', due_on: '2026-12-04',
    } })
    expect(rows.find(row => row.entity === 'submission')).toMatchObject({ rev: 1, value: { status: 'pending' } })
  } finally {
    gate.resolve()
  }
})

test('版本拒收顯示欄位原意及實際修改者，重排後再拒可放棄', async ({ page, context }) => {
  const sent = await serverClass(page, context, ([op], count) => ({
    class_seq: 1, receipts: [receipt(op, 'STALE_STATE', {
      rev: count + 1, value: { ...initial, title: '測試遠端01', page_text: 'p.13' },
      last_op_id: '測試遠端操作編號', actor: { kind: 'teacher', id: count === 1 ? '測試不同帳號' : 'test-account-01' },
      committed_at: committedAt,
    })],
  }))
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試作業02')
  await field(page, '頁碼').fill('p.13')
  await save(page).click()
  await expect(head(page)).toHaveAccessibleName('要處理 1')
  await head(page).click()
  const box = syncPanel(page)
  for (const value of ['已有較新的紀錄', '任務名稱', '頁碼', '這次想改', '目前值', '測試遠端01', '修改人', '老師', '時間']) {
    await expect(box.getByText(value, { exact: true })).toBeVisible()
  }
  await expect(box).not.toContainText(/測試不同帳號|測試遠端操作編號/)
  await button(box, '仍要改').click()
  await expect(box.getByText('你自己', { exact: true })).toBeVisible()
  expect(sent).toHaveLength(2)
  expect(sent[1].op_id).not.toBe(sent[0].op_id)
  expect(sent[1].expect).toEqual({ rev: 2 })
  expect(sent[1].payload).toEqual({ task_id: taskId, title: '測試作業02' })
  await button(box, '不改了').click()
  await expect(box.getByText('需要處理 1 則')).toHaveCount(0)
  expect(sent).toHaveLength(2)
})

test('離線入列，重整復線送出原信封並結算', async ({ page, context }) => {
  let offline = true
  const sent = await serverClass(page, context, ([op]) => ({ class_seq: 2, receipts: [receipt(op)] }), () => offline)
  await context.setOffline(true)
  await open(page, taskId)
  await field(page, '任務名稱').fill('測試離線01')
  await save(page).click()
  await expect(card(page, taskId)).toContainText('測試離線01')
  const [queued] = await storage(page, 'queuedOps', 'getAll')
  expect(queued).toMatchObject({ type: 'task.update', expect: { rev: 1 }, payload: { task_id: taskId, title: '測試離線01' } })
  await context.setOffline(false)
  offline = false
  await page.clock.setFixedTime(new Date('2026-12-02T00:01:00Z'))
  await page.reload()
  await expect.poll(() => storage(page, 'queuedOps', 'getAll')).toEqual([])
  expect(sent.length).toBeGreaterThan(0)
  for (const op of sent) expect(op).toMatchObject({ op_id: queued.op_id, expect: queued.expect, payload: queued.payload })
  const rows = await storage(page, 'confirmedRows', 'getAll')
  expect(rows.find(row => row.entity === 'task')).toMatchObject({ rev: 2, value: { title: '測試離線01' } })
})

for (const [code, reason] of [['ENTITY_INACTIVE', '這筆資料已停用'], ['NOT_FOUND', '找不到原資料']]) {
  test('編輯收到' + reason + '後撤投影，只可結清', async ({ page, context }) => {
    const sent = await serverClass(page, context, ([op]) => ({ class_seq: 1, receipts: [receipt(op, code)] }))
    await open(page, taskId)
    await field(page, '任務名稱').fill('測試作業02')
    await save(page).click()
    await expect(head(page)).toHaveAccessibleName('要處理 1')
    await expect(card(page, taskId)).toContainText(title)
    await head(page).click()
    const box = syncPanel(page)
    await expect(box.getByText(reason, { exact: true })).toBeVisible()
    await expect(button(box, '仍要改')).toHaveCount(0)
    await button(box, '知道了').click()
    await expect(box.getByText('需要處理 1 則')).toHaveCount(0)
    expect(sent).toHaveLength(1)
    expect(sent[0].type).toBe('task.update')
  })
}

for (const [status, patch, reason] of [
  ['未建成', { notCreated: true }, '這個班沒有建成，不能再記'],
  ['已封存', { classSummary: { status: 'archived' }, classSummaryRev: 8 }, '這個班已封存，不能再記'],
]) {
  test('補驗' + status + '時已開任務編輯保留欄位，鍵盤送出零操作', async ({ page }) => {
    const { taskId } = await prepare(page)
    await open(page, taskId)
    await field(page, '任務名稱').fill('測試班務舊表單')
    await expect(save(page)).toBeEnabled()
    await run(page, 'studentMode', 'setClassState', patch, DEMO_SCOPE)
    await expect(save(page)).toBeDisabled()
    await expect(dialog(page)).toContainText(reason)
    await expect(field(page, '任務名稱')).toHaveValue('測試班務舊表單')
    await field(page, '任務名稱').press('Enter')
    await dialog(page).locator('form').evaluate(node => node.requestSubmit())
    expect((await inspect(page)).queue).toEqual([])
    await button(dialog(page), '取消').click()
    await expect(more(page, taskId)).toBeFocused()
    await expect(card(page, taskId)).toContainText(title)
  })
}

test.describe('連線面板截止日文字', () => {
  test('截止日拒收顯示兩個斜線日期，非日期欄保留原文字', async ({ page, context }) => {
    const sent = await serverClass(page, context, ([op]) => ({
      class_seq: 1, receipts: [receipt(op, 'STALE_STATE', {
        rev: 2, value: { ...initial, title: '合成遠端任務', due_on: '2026-12-05', page_text: '' },
        actor: { kind: 'teacher', id: 'synthetic-teacher' }, committed_at: committedAt,
      })],
    }))
    await open(page, taskId)
    await field(page, '任務名稱').fill('合成修改任務')
    await field(page, '頁碼').fill('p.13')
    await field(page, '截止日').fill('2026/12/04')
    await save(page).click()
    await expect(head(page)).toHaveAccessibleName('要處理 1')
    await head(page).click()
    const box = syncPanel(page)
    const cells = label => box.getByRole('row', { name: new RegExp('^' + label) }).getByRole('cell')
    await expect.soft(cells('截止日')).toHaveText(['2026/12/04', '2026/12/05'])
    await expect(cells('任務名稱')).toHaveText(['合成修改任務', '合成遠端任務'])
    await expect(cells('頁碼')).toHaveText(['p.13', '空白'])
    expect(sent).toHaveLength(1)
    expect(sent[0].payload.due_on).toBe('2026-12-04')
  })
})
