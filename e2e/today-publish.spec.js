import { expect, test } from '@playwright/test'
import { expectCheckinReturn } from './checkin-fixture.js'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

test.use({ timezoneId: 'Asia/Taipei' })

const now = '2026-11-28T23:59:59+08:00'
const opener = page => page.getByRole('button', { name: '發布新任務' })
const form = page => page.locator('.ppt-today-form')
const submit = page => form(page).getByRole('button', { name: '發布', exact: true })
const field = (page, name) => form(page).getByLabel(name, { exact: true })
const result = page => page.locator('.ppt-publish-result')
const live = page => page.locator('.ppt-publish-announcement')
const task = (page, title) => page.locator('.ppt-today-card__body').filter({ hasText: title })
const inspect = (page, scope = DEMO_SCOPE) => page.evaluate(value => window.__pptTest.studentMode.inspect(value), scope)
const journal = page => page.locator('.ppt-journal__title button')

async function prepare(page, { seed = true, width = 1180, height = 820 } = {}) {
  await page.clock.setFixedTime(new Date(now))
  await page.setViewportSize({ width, height })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(async ({ scope, seed }) => {
    if (seed) await window.__pptTest.demoClass.enter()
    else window.__pptTest.studentMode.selectClass(scope)
    window.__pptTest.shell.navigate('work')
  }, { scope: DEMO_SCOPE, seed })
  await expect(opener(page)).toBeEnabled()
}

async function fillForm(page, title, dueOn, pageText) {
  await opener(page).press('Enter')
  await field(page, '任務名稱').fill(title)
  if (dueOn !== undefined) await field(page, '截止日').fill(dueOn)
  if (pageText) await field(page, '頁碼').fill(pageText)
}

test('空白、無效日期、未讀取及空名冊都不建立操作', async ({ page }) => {
  await prepare(page)
  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(opener(page)).toHaveCount(0)
  await page.evaluate(() => {
    const read = IDBObjectStore.prototype.getAll
    const callbacks = []
    let holding = true
    IDBObjectStore.prototype.getAll = function (...args) {
      const request = read.apply(this, args)
      if (this.name === 'confirmedRows') {
        const listen = request.addEventListener.bind(request)
        request.addEventListener = (type, callback, options) => listen(type, event => {
          if (type === 'success' && holding) callbacks.push(() => callback(event))
          else callback(event)
        }, options)
      }
      return request
    }
    window.finishProjectedRead = () => {
      holding = false
      IDBObjectStore.prototype.getAll = read
      callbacks.forEach(finish => finish())
    }
    window.__pptTest.shell.navigate('work')
  })
  await expect(opener(page)).toBeDisabled()
  await opener(page).press('Enter')
  await expect(form(page)).toHaveCount(0)
  await page.evaluate(() => window.finishProjectedRead())
  await expect(opener(page)).toBeEnabled()
  await fillForm(page, '   ')
  await expect(submit(page)).toBeDisabled()
  await field(page, '任務名稱').press('Enter')
  await field(page, '任務名稱').fill('測試作業')
  await field(page, '截止日').fill('')
  await expect(submit(page)).toBeDisabled()
  await field(page, '任務名稱').press('Enter')
  expect((await inspect(page)).queue).toEqual([])

  const empty = { ...DEMO_SCOPE, classId: 'publish-empty' }
  await selectClass(page, empty)
  await expect(opener(page)).toBeEnabled()
  if (!(await form(page).count())) await opener(page).click()
  await expect(field(page, '任務名稱')).toHaveValue('')
  await field(page, '任務名稱').fill('測試作業')
  await expect(form(page)).toContainText('全班 0 人')
  await expect(submit(page)).toBeDisabled()
  expect((await inspect(page, empty)).queue).toEqual([])
})

test('今天截止立即投影，連按與 Enter 只存一筆，離線點收接到發布版本', async ({ page, context }, testInfo) => {
  await prepare(page)
  await page.evaluate(async studentId => {
    await window.__pptTest.plaza.updateStudent(24, { enrollment_status: 'home_study' })
    const { rows } = await window.__pptTest.studentMode.inspect()
    const student = rows.find(row => row.entity === 'student' && row.key.student_id === studentId)
    await window.__pptTest.studentMode.writeRows([{ ...student, rev: student.rev + 1, value: {
      ...student.value, exempt_rules: [{ keyword: '測試', taskType: '作業' }],
    } }])
  }, studentIdOf(25))
  await context.setOffline(true)
  await fillForm(page, '測試習作', '2026-11-28', 'p.14')
  await expect(form(page)).toContainText('全班 24 人')
  await form(page).evaluate(node => {
    node.addEventListener('submit', () => node.requestSubmit(), { once: true })
  })
  await field(page, '任務名稱').press('Enter')
  await expect(result(page)).toContainText('發布待送：測試習作 p.14')
  await expect(form(page)).toHaveCount(0)
  await expect(opener(page)).toBeFocused()
  await expect(task(page, '測試習作')).toContainText('待收 23｜完成 0/23')
  const { queue: [operation] } = await inspect(page)
  expect((await inspect(page)).queue).toHaveLength(1)
  expect(operation).toMatchObject({ type: 'task.create', payload: {
    title: '測試習作', task_type: '作業', page_text: 'p.14', published_on: '2026-11-28', due_on: '2026-11-28',
    assignee_ids: [...Array.from({ length: 23 }, (_, index) => studentIdOf(index + 1)), studentIdOf(25)],
  } })

  await task(page, '測試習作').click()
  await expect(page.getByRole('heading', { name: '點收：測試習作 p.14' })).toBeFocused()
  await page.locator(`[data-checkin-student="${studentIdOf(1)}"] .ppt-checkin-card__mark`).click()
  await page.getByRole('button', { name: '完成點收', exact: true }).click()
  await expect(page.locator('.ppt-checkin')).toHaveCount(0)
  await expectCheckinReturn(page, task(page, '測試習作'))
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(24)
  for (const checkin of queue.slice(1)) {
    expect(checkin).toMatchObject({
      type: 'submission.set_status', expect: { after_op: operation.op_id }, payload: { task_id: operation.payload.task_id },
    })
  }
  await writeFile(testInfo.outputPath('發布與點收.json'), JSON.stringify(queue, null, 2))
})

test('瀏覽歷史日跨午夜後由裝置日期發布，預設截止跟到明天，待送可跳到', async ({ page, context }) => {
  await prepare(page)
  await context.setOffline(true)
  await journal(page).click()
  await page.locator('[data-date="2026-11-27"]').click()
  await journal(page).click()
  await fillForm(page, '測試跨日')
  await expect(field(page, '截止日')).toHaveValue('2026-11-29')
  await page.clock.setFixedTime(new Date('2026-11-29T00:00:01+08:00'))
  await field(page, '任務名稱').press('Enter')
  await expect(result(page)).toContainText('發布待送：測試跨日')
  await expect(result(page)).toContainText('截止 11/30')
  await expect(task(page, '測試跨日')).toHaveCount(0)
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(1)
  expect(queue[0].payload).toMatchObject({ published_on: '2026-11-29', due_on: '2026-11-30' })
  await page.keyboard.press('Tab')
  await expect(result(page).getByRole('button', { name: '跳到 11/30' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(result(page)).toHaveCount(0)
  await expect(opener(page)).toBeFocused()
  await expect(task(page, '測試跨日')).toContainText('待收 25')
  await expect(page.locator('.ppt-today-card')).toContainText('截止 11/30')
})

test('寫入失敗保留欄位且可重試，班未建成由本機交易擋下', async ({ page, context }) => {
  await prepare(page)
  await context.setOffline(true)
  await fillForm(page, '測試寫入', '2026-11-28', 'p.2')
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value) {
      if (this.name === 'queuedTargets' && window.failPublish) {
        throw new DOMException('測試寫入失敗', 'QuotaExceededError')
      }
      return put.call(this, value)
    }
    window.failPublish = true
  })
  await submit(page).click()
  await expect(form(page).getByRole('alert')).toHaveText('存不進這台裝置')
  await expect(field(page, '任務名稱')).toHaveValue('測試寫入')
  await expect(field(page, '頁碼')).toHaveValue('p.2')
  await expect(field(page, '截止日')).toHaveValue('2026-11-28')
  await expect(result(page)).toHaveCount(0)
  expect((await inspect(page)).queue).toEqual([])
  await page.evaluate(async () => {
    window.failPublish = false
    await window.__pptTest.studentMode.setClassState({ notCreated: true })
  })
  await submit(page).click()
  await expect(form(page).getByRole('alert')).toHaveText('這個班沒有建成，不能再記')
  await expect(submit(page)).toBeDisabled()
  expect((await inspect(page)).queue).toEqual([])
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: false }))
  await form(page).getByRole('button', { name: '取消' }).click()
  await fillForm(page, '測試寫入', '2026-11-28', 'p.2')
  await submit(page).click()
  await expect(result(page)).toContainText('發布待送：測試寫入 p.2')
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(1)
  expect(queue[0].client_seq).toBe(1)
})

function selectClass(page, scope) {
  return page.evaluate(value => {
    window.__pptTest.studentMode.selectClass(value)
    window.__pptTest.shell.navigate('work')
  }, scope)
}

test('兩分頁同時發布只留一筆，切班不顯示原班結果且返回保留', async ({ page, context }) => {
  await prepare(page)
  const peer = await context.newPage()
  await prepare(peer, { seed: false })
  await context.setOffline(true)
  await Promise.all([fillForm(page, '測試同時發布', '2026-11-28'), fillForm(peer, '測試同時發布', '2026-11-28')])
  await Promise.all([submit(page).click(), submit(peer).click()])
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(1)
  await expect.poll(async () => (await result(page).count()) + (await result(peer).count())).toBe(1)
  const [winner, other] = await result(page).count() ? [page, peer] : [peer, page]
  await expect(form(other).getByRole('alert')).toHaveText('這份任務已有發布紀錄')
  const scope = { ...DEMO_SCOPE, classId: 'publish-other' }
  await selectClass(winner, scope)
  await expect(result(winner)).toHaveCount(0)
  await expect(task(winner, '測試同時發布')).toHaveCount(0)
  expect((await inspect(winner, scope)).queue).toEqual([])
  await selectClass(winner, DEMO_SCOPE)
  await expect(result(winner)).toContainText('發布待送：測試同時發布')
  await result(winner).getByRole('button', { name: '關掉' }).press('Space')
  await expect(result(winner)).toHaveCount(0)
  await expect(opener(winner)).toBeFocused()
  expect((await inspect(winner)).queue).toHaveLength(1)
})

async function controlled(context, origin, { reject = false } = {}) {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const operations = []
  const receipts = []
  const rows = []
  const serverTime = new Date(now).toISOString()
  let sequence = 1
  await context.route(`${origin}/api/v2/**`, async route => {
    const path = new URL(route.request().url()).pathname
    const request = route.request().postDataJSON()
    const respond = json => route.fulfill({ json })
    if (path.endsWith('/read/classes')) return respond({ server_time: serverTime, classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const full = path.endsWith('/state')
      const stream = { items: [], next: null }
      return respond({
        server_time: serverTime, class_id: request.class_id, class_seq: sequence, rows, legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: stream, operations: stream }
          : { full: false, since_seq: request.since_seq, transactions: [], operations: [] }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    operations.push(...request.ops)
    await gate
    const batch = request.ops.map(op => {
      const base = { op_id: op.op_id, op_type: op.type, replayed: false, changes: [], warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
      if (reject) return { ...base, status: 'rejected', code: 'ID_CONFLICT', class_seq: null, committed_at: null }
      const { task_id, assignee_ids, ...fields } = op.payload
      const changed = (entity, key, value) => ({
        entity, key, value, rev: 1, prev_rev: 0, prev_value: null, last_op_id: op.op_id,
      })
      const changes = [
        changed('task', { task_id }, { ...fields, semester: '115-1', voided: false }),
        ...assignee_ids.map(student_id => changed('submission', { task_id, student_id }, { assignment_active: true, status: 'pending' })),
      ]
      rows.push(...changes)
      return { ...base, status: 'committed', code: 'OK', class_seq: ++sequence, committed_at: serverTime, changes }
    })
    receipts.push(...batch)
    return respond({ server_time: serverTime, class_seq: sequence, receipts: batch })
  })
  return { operations, receipts, release }
}

async function startControlled(page, size) {
  await prepare(page, size)
  await page.evaluate(() => window.__pptTest.board.loadConfirmed({ rows: [], token: 'a'.repeat(64) }))
}

async function capture(page, testInfo, state) {
  if (page.viewportSize().width === 390) {
    await page.locator('[data-ppt-work-col="2"]').evaluate(node => node.scrollIntoView({ block: 'start' }))
  }
  const metrics = await result(page).evaluate(node => ({
    controls: [...node.querySelectorAll('button')].map(button => ({
      name: button.textContent, width: button.offsetWidth, height: button.offsetHeight, font: parseFloat(getComputedStyle(button).fontSize),
    })),
    text: [...node.querySelectorAll('strong, small')].map(text => ({
      value: text.textContent, font: parseFloat(getComputedStyle(text).fontSize),
    })),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }))
  for (const { width, height, font } of metrics.controls) {
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    expect(font).toBeGreaterThanOrEqual(12)
  }
  for (const { font } of metrics.text) expect(font).toBeGreaterThanOrEqual(12)
  expect(metrics.overflow).toBe(0)
  await writeFile(testInfo.outputPath(`${state}-量測.json`), JSON.stringify({
    ...metrics, announcement: await live(page).ariaSnapshot(), result: await result(page).ariaSnapshot(),
  }, null, 2))
  await page.screenshot({ path: testInfo.outputPath(`${state}.png`), animations: 'disabled' })
}

for (const [width, height] of [[1180, 820], [1440, 900], [390, 844]]) {
  test(`受控發布在 ${width} 寬先待送、收據成立後改播報，保留關掉與跳到`, async ({ page, context }, testInfo) => {
    const origin = process.env.PPT_BACKEND_ORIGIN
    test.skip(!origin, '需要指定本機受控收據位址')
    expect(new URL(origin).hostname).toBe('127.0.0.1')
    const backend = await controlled(context, origin)
    try {
      await startControlled(page, { width, height })
      await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([
        { title: '數學習作 p.12', counts: { on_time: 20 } },
        { title: '國語習作 p.8', counts: { on_time: 22 } },
      ]))
      await fillForm(page, '數學習作', undefined, 'p.14')
      await submit(page).press('Enter')
      await expect(result(page)).toContainText('發布待送：數學習作 p.14')
      await expect(live(page)).toHaveText('發布待送：數學習作 p.14。截止 11/29，今天的任務裡看不到')
      await expect(live(page)).toHaveAttribute('aria-atomic', 'true')
      await expect(opener(page)).toBeFocused()
      await expect.poll(() => backend.operations.length).toBe(1)
      await capture(page, testInfo, '發布之後')
      backend.release()
      await expect(result(page)).toContainText('已發布：數學習作 p.14')
      await expect(live(page)).toHaveText('已發布：數學習作 p.14。截止 11/29，今天的任務裡看不到')
      const { queue, rows } = await inspect(page)
      expect(queue).toEqual([])
      const [operation] = backend.operations
      expect(rows.filter(row => row.last_op_id === operation.op_id)).toHaveLength(26)
      expect(backend.receipts[0]).toMatchObject({ status: 'committed', op_id: operation.op_id })
      await capture(page, testInfo, '發布成立')
      await writeFile(testInfo.outputPath('操作與收據.json'), JSON.stringify({ operation, receipt: backend.receipts[0] }, null, 2))
      await result(page).getByRole('button', { name: '跳到 11/29' }).press('Enter')
      await expect(task(page, '數學習作 p.14')).toBeVisible()
      await expect(result(page)).toHaveCount(0)
      await expect(opener(page)).toBeFocused()
    } finally {
      backend.release()
    }
  })
}

test('受控拒絕只留下同筆需要處理，撤掉預估卡片', async ({ page, context }, testInfo) => {
  const origin = process.env.PPT_BACKEND_ORIGIN
  test.skip(!origin, '需要指定本機受控收據位址')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const backend = await controlled(context, origin, { reject: true })
  try {
    await startControlled(page)
    await fillForm(page, '測試拒絕', '2026-11-28')
    await submit(page).click()
    await expect(result(page)).toContainText('發布待送：測試拒絕')
    await expect(task(page, '測試拒絕')).toBeVisible()
    backend.release()
    await expect(result(page)).toContainText('需要處理：測試拒絕')
    await expect(live(page)).toHaveText('需要處理：測試拒絕')
    await expect(task(page, '測試拒絕')).toHaveCount(0)
    const { queue, attention } = await inspect(page)
    expect(queue).toEqual([])
    expect(attention.map(item => [item.op_id, item.code])).toEqual([[backend.operations[0].op_id, 'ID_CONFLICT']])
    await result(page).getByRole('button', { name: '關掉' }).click()
    expect((await inspect(page)).attention).toHaveLength(1)
    await writeFile(testInfo.outputPath('拒絕收據.json'), JSON.stringify(backend.receipts, null, 2))
  } finally {
    backend.release()
  }
})

test('受控收據由另一分頁寫回，發布頁重讀成立，開著的同內容表單擋下重複發布', async ({ page, context }) => {
  const origin = process.env.PPT_BACKEND_ORIGIN
  test.skip(!origin, '需要指定本機受控收據位址')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const backend = await controlled(context, origin)
  try {
    await startControlled(page)
    await fillForm(page, '測試重讀', '2026-11-28')
    const publisher = await context.newPage()
    await publisher.addInitScript(() => {
      const request = navigator.locks.request.bind(navigator.locks)
      navigator.locks.request = (name, options, callback) => {
        if (name !== 'ppt-revamp-sender') return request(name, options, callback)
        // 這個分頁只寫本機，由原分頁的送出器處理收據。
        return new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
      }
    })
    await prepare(publisher, { seed: false })
    await fillForm(publisher, '測試重讀', '2026-11-28')
    await submit(publisher).click()
    await expect(result(publisher)).toContainText('發布待送：測試重讀')
    await expect.poll(() => backend.operations.length, { timeout: 10_000 }).toBe(1)
    backend.release()
    await expect(result(publisher)).toContainText('已發布：測試重讀')
    expect((await inspect(publisher)).queue).toEqual([])
    await submit(page).click()
    await expect(form(page).getByRole('alert')).toHaveText('這份任務已有發布紀錄')
    expect((await inspect(page)).queue).toEqual([])
    expect(backend.operations).toHaveLength(1)
  } finally {
    backend.release()
  }
})
