import { expect, test } from '@playwright/test'
import { expectCheckinReturn } from './checkin-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'
import { Buffer } from 'node:buffer'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import ExcelJS from 'exceljs'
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
      ...student.value, exempt_subjects: ['國語'],
    } }])
  }, studentIdOf(25))
  await context.setOffline(true)
  await fillForm(page, '測試習作', '2026-11-28', 'p.14')
  await form(page).getByRole('radio', { name: '國語', exact: true }).click()
  await expect(form(page).getByRole('button', { name: '不用交 2 人', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await form(page).evaluate(node => {
    node.addEventListener('submit', () => node.requestSubmit(), { once: true })
  })
  await field(page, '任務名稱').press('Enter')
  await expect(result(page)).toContainText('發布待送：測試習作 p.14')
  await expect(form(page)).toHaveCount(0)
  await expect(opener(page)).toBeFocused()
  await expect(task(page, '測試習作')).toContainText('待收 23 完成 0/23')
  const { queue: [operation] } = await inspect(page)
  expect((await inspect(page)).queue).toHaveLength(1)
  expect(operation).toMatchObject({ type: 'task.create', payload: {
    title: '測試習作', task_type: '作業', page_text: 'p.14', subject: '國語', published_on: '2026-11-28', due_on: '2026-11-28',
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
  await expect(form(page).getByRole('alert')).toHaveText('這個班沒有建成，不能再記')
  await expect(submit(page)).toBeDisabled()
  await expect(field(page, '任務名稱')).toHaveValue('測試寫入')
  await expect(field(page, '頁碼')).toHaveValue('p.2')
  await expect(field(page, '截止日')).toHaveValue('2026-11-28')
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

async function controlled(context, origin, { reject = false, rejectFirstOnly = false, exemptSeats = [], loseFirst = false } = {}) {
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
    if (loseFirst && operations.length === 1) return route.abort()
    const batch = request.ops.map(op => {
      const base = { op_id: op.op_id, op_type: op.type, replayed: false, changes: [], warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
      if (reject && (!rejectFirstOnly || op.op_id === operations[0].op_id)) {
        return { ...base, status: 'rejected', code: reject === true ? 'ID_CONFLICT' : reject,
          class_seq: null, committed_at: null }
      }
      if (op.type === 'submission.set_status') {
        const { task_id, student_id, status } = op.payload
        const value = { assignment_active: true, status }
        const key = { task_id, student_id }
        const changes = [{ entity: 'submission', key, value, rev: 2, prev_rev: 1, last_op_id: op.op_id,
          prev_value: { assignment_active: true, status: 'pending' } }]
        rows.push(...changes)
        return { ...base, status: 'committed', code: 'OK', class_seq: ++sequence, committed_at: serverTime, changes }
      }
      const { task_id, assignee_ids, ...fields } = op.payload
      const changed = (entity, key, value) => ({
        entity, key, value, rev: 1, prev_rev: 0, prev_value: null, last_op_id: op.op_id,
      })
      const changes = [
        changed('task', { task_id }, { ...fields, semester: '115-1', voided: false }),
        ...assignee_ids.map(student_id => changed('submission', { task_id, student_id }, {
          assignment_active: true, status: exemptSeats.map(studentIdOf).includes(student_id) ? 'exempt' : 'pending',
        })),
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


const button = (root, name) => root.getByRole('button', { name, exact: true })
const audience = page => form(page).getByRole('group', { name: '指派對象' })
const seatButton = (page, seat, name = '測試' + String(seat).padStart(2, '0')) =>
  button(audience(page), seat + ' 號 ' + name)
const connection = page => page.getByRole('dialog', { name: '連線與待送' })
const studentSeat = (page, seat) => page.locator('.ppt-student-mode [data-seat="' + seat + '"]')

async function chooseSeats(page, seats) {
  await button(audience(page), '選部分').click()
  for (const seat of seats) await seatButton(page, seat).click()
}

test('全班一次發布，部分清空由表單與送出入口共同擋下', async ({ page }) => {
  await prepare(page)
  await fillForm(page, '測試全班', '2026-11-28', 'p.1')
  await expect(audience(page)).toContainText('全班 25 人')
  await chooseSeats(page, [1])
  await seatButton(page, 1).press('Space')
  await expect(audience(page)).toContainText('選了 0 人')
  await expect(submit(page)).toBeDisabled()
  await field(page, '任務名稱').press('Enter')
  await form(page).evaluate(node => node.requestSubmit())
  expect((await inspect(page)).queue).toEqual([])
  await button(audience(page), '改回全班').click()
  await expect(audience(page)).toContainText('全班 25 人')
  await expect(field(page, '頁碼')).toHaveValue('p.1')
  await submit(page).click()
  await expect(task(page, '測試全班')).toContainText('待收 25 完成 0/25')
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(1)
  expect(queue[0].payload.assignee_ids).toEqual(Array.from({ length: 25 }, (_, index) => studentIdOf(index + 1)))
})

for (const [width, height] of [[1180, 820], [820, 820], [390, 844]]) {
  test('部分名冊可用鍵盤走完整入口、保留欄位與回焦，寬度 ' + width, async ({ page }, info) => {
    await prepare(page, { width, height })
    await page.evaluate(() => window.__pptTest.plaza.updateStudent(2, { name: '測試01' }))
    const villager = page.locator('.ppt-plaza-card').first()
    await expect(villager).toBeAttached()
    const rect = () => villager.evaluate(node => {
      const { width, height, left } = node.getBoundingClientRect()
      return { width, height, left }
    })
    const thirdBefore = await rect()
    await fillForm(page, '測試鍵盤', '2026-11-28', 'p.2')
    const choose = button(audience(page), '選部分')
    await choose.press('Enter')
    const first = seatButton(page, 1)
    const second = seatButton(page, 2, '測試01')
    const seats = audience(page).locator('[aria-pressed]')
    await expect(seats).toHaveText(Array.from({ length: 25 }, (_, index) => String(index + 1).padStart(2, '0')))
    await expect(first).toBeFocused()
    const initialColor = await first.evaluate(node => getComputedStyle(node).backgroundColor)
    await page.keyboard.press('Enter')
    await expect(first).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => first.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(initialColor)
    await expect(first).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(second).toBeFocused()
    await page.keyboard.press('Space')
    await expect(second).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(first).toBeFocused()
    await expect(audience(page)).toContainText('選了 2 人')
    await expect.poll(() => form(page).evaluate(node => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      form: node.scrollWidth - node.clientWidth,
    }))).toEqual({ page: 0, form: 0 })
    await seatButton(page, 25).scrollIntoViewIfNeeded()
    await expect(seatButton(page, 25)).toBeInViewport()
    expect(await seatButton(page, 25).evaluate(node => {
      const rect = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    })).toBe(true)
    await audience(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('選人-' + width + '.png'), animations: 'disabled' })
    await button(audience(page), '改回全班').click()
    await expect(choose).toBeFocused()
    await expect(field(page, '頁碼')).toHaveValue('p.2')
    await choose.click()
    await button(form(page), '取消').click()
    await expect(opener(page)).toBeFocused()
    expect(await rect()).toEqual(thirdBefore)
    await fillForm(page, '測試關閉')
    await choose.click()
    await opener(page).click()
    await expect(opener(page)).toBeFocused()
    await fillForm(page, '測試送出', '2026-11-28')
    await choose.click()
    await second.click()
    await first.click()
    await submit(page).press('Enter')
    await expect(opener(page)).toBeFocused()
    await expect(task(page, '測試送出')).toContainText('待收 2 完成 0/2')
    expect((await inspect(page)).queue[0].payload.assignee_ids).toEqual([studentIdOf(1), studentIdOf(2)])
    await result(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('發布-' + width + '.png'), animations: 'disabled' })
  })
}

test('部分指派預覽、確認及學生正式繳交，讀取端使用同一批學生', async ({ page, context }) => {
  const origin = process.env.PPT_BACKEND_ORIGIN
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const backend = await controlled(context, origin, { exemptSeats: [7] })
  try {
    await startControlled(page)
    await page.evaluate(async id => {
      const { studentMode } = window.__pptTest
      const row = (await studentMode.inspect()).rows.find(row => row.entity === 'student' && row.key.student_id === id)
      await studentMode.writeRows([{ ...row, rev: row.rev + 1,
        value: { ...row.value, exempt_rules: [{ keyword: '測試指定', taskType: '作業' }] } }])
    }, studentIdOf(7))
    await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([{ title: '測試指定 p.2' }]))
    await fillForm(page, '測試指定', '2026-11-28', 'p.1')
    await chooseSeats(page, [1, 3, 7])
    await submit(page).click()
    await expect(task(page, '測試指定 p.1')).toContainText('待收 3 完成 0/3')
    await expect.poll(() => backend.operations.length).toBe(1)
    const publish = backend.operations[0]
    expect(publish.payload.assignee_ids).toEqual([1, 3, 7].map(studentIdOf))
    await page.evaluate(() => window.__pptTest.studentMode.enter())
    const choices = page.getByRole('radiogroup', { name: '今天的作業' })
    await expect(choices.getByRole('radio', { name: '測試指定 p.2' })).toBeVisible()
    await choices.getByRole('radio', { name: '測試指定 p.1' }).check()
    await expect(studentSeat(page, 2)).toContainText('沒有這份作業')
    await expect(studentSeat(page, 2)).toHaveAttribute('aria-disabled', 'true')
    await expect(studentSeat(page, 2)).toHaveAttribute('tabindex', '-1')
    await studentSeat(page, 2).dispatchEvent('click')
    expect((await inspect(page)).queue.map(op => op.type)).toEqual(['task.create'])
    await expect(studentSeat(page, 1)).toHaveAttribute('aria-disabled', 'true')
    backend.release()
    await expect(studentSeat(page, 1)).not.toHaveAttribute('aria-disabled', 'true')
    await page.getByRole('radio', { name: '準時', exact: true }).check()
    await studentSeat(page, 1).click()
    await expect(studentSeat(page, 1)).toContainText('準時')
    await expect.poll(() => backend.operations.length).toBe(2)
    expect(backend.operations[1]).toMatchObject({ type: 'submission.set_status', expect: { rev: 1 },
      payload: { student_id: studentIdOf(1), task_id: publish.payload.task_id, status: 'on_time' } })
    await page.evaluate(() => window.__pptTest.studentMode.leave())
    await expect(task(page, '測試指定 p.1')).toContainText('待收 1 完成 1/2')
    const rows = (await inspect(page)).rows
    expect(rows.filter(row => row.entity === 'submission' && row.key.task_id === publish.payload.task_id)
      .map(row => row.key.student_id).sort()).toEqual([1, 3, 7].map(studentIdOf))
    const villager = seat => page.locator('.ppt-plaza-card[data-ppt-student="' + studentIdOf(seat) + '"]')
    await expect(villager(1)).toHaveAccessibleName(/今天的作業完成數 1\/2/)
    await expect(villager(2)).toHaveAccessibleName(/今天的作業完成數 0\/1/)
    await expect(villager(7)).toHaveAccessibleName(/今天的作業完成數 0\/1/)
    await expect(page.locator('.ppt-plaza-squad').first()).toContainText('17%')
    await expect(page.locator('.ppt-work-topbar')).toContainText('4%')
    await page.locator('[data-ppt-function="tasks"]').click()
    const overview = page.getByRole('dialog', { name: '任務總覽' })
    const card = overview.locator('[data-task-overview-card]').filter({ hasText: '測試指定 p.1' })
    await expect(card).toContainText('1/2')
    await button(card, '展開').click()
    await expect(card.getByText('測試02')).toHaveCount(0)
    await button(card, '批次操作').click()
    await expect(card.getByRole('checkbox')).toHaveCount(1)
    await button(overview, '依學生').click()
    const studentOverview = seat => overview.locator('.ppt-task-overview__student').filter({ hasText: `測試0${seat}` })
    await expect(studentOverview(2)).not.toContainText('測試指定 p.1')
    await expect(studentOverview(3)).toContainText('測試指定 p.1')
    await page.keyboard.press('Escape')
    await villagerPassport(page, villager(2), '測試指定 p.1')
    await context.setOffline(true)
    const pending = rows.find(row => row.entity === 'submission' && row.key.task_id === publish.payload.task_id &&
      row.key.student_id === studentIdOf(3))
    await page.evaluate(row => window.__pptTest.studentMode.writeRows([{ ...row, rev: row.rev + 1,
      value: { ...row.value, status: 'on_time' } }]), pending)
    await expect(task(page, '測試指定 p.1')).toContainText('完成 2/2')
    await task(page, '測試指定 p.1').click()
    const taskPlaza = page.locator('.ppt-plaza[data-task-overview]')
    await expect(taskPlaza.locator('[data-ppt-student="' + studentIdOf(2) + '"]')).toHaveAccessibleName(/沒有這份作業/)
    await villagerPassport(page, villager(2), '測試指定 p.1')
    await button(taskPlaza, '關掉').click()
    await page.evaluate(async () => {
      const { studentMode } = window.__pptTest
      const row = (await studentMode.inspect()).rows.find(row => row.entity === 'student')
      await studentMode.writeRows([{ ...row, key: { student_id: 'test-extra-student' },
        value: { ...row.value, name: '測試26', seat_number: 26 } }])
    })
    await expect(task(page, '測試指定 p.1')).toContainText('完成 2/2')

    await page.evaluate(row => window.__pptTest.studentMode.writeRows([{ ...row, rev: row.rev + 2 }]), pending)
    await expect(task(page, '測試指定 p.1')).toContainText('待收 1 完成 1/2')
    const squad = page.locator('.ppt-plaza-squad').first()
    const squadName = await squad.getByRole('heading').innerText()
    const squadRate = squad.locator('.ppt-plaza-squad__pct')
    await expect(squadRate).toHaveText('14%')
    const squadPercent = await squadRate.innerText()
    await task(page, '測試指定 p.1').click()
    await expect(page.getByRole('heading', { name: '點收：測試指定 p.1' })).toBeFocused()
    const checkinSquad = page.getByRole('region', { name: squadName, exact: true })
    await expect(checkinSquad.locator('.ppt-checkin-area__rate')).toHaveText(squadPercent)
  } finally {
    backend.release()
  }
})

async function villagerPassport(page, card, absentTitle) {
  await card.click()
  const passport = page.getByRole('dialog', { name: '2號 測試02' })
  await expect(passport).toBeVisible()
  await expect(passport.getByText(absentTitle, { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
}

test('離線部分發布重整原筆，失效名冊保持原輸入且整筆拒寫', async ({ page, context }) => {
  const origin = process.env.PPT_BACKEND_ORIGIN
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const backend = await controlled(context, origin, { loseFirst: true })
  try {
    await startControlled(page)
    await context.setOffline(true)
    await fillForm(page, '測試重送', undefined, 'p.3')
    await chooseSeats(page, [1, 3])
    await submit(page).click()
    await expect(result(page)).toContainText('發布待送：測試重送 p.3')
    await button(result(page), '跳到 11/29').click()
    await expect(task(page, '測試重送 p.3')).toContainText('待收 2 完成 0/2')
    const [original] = (await inspect(page)).queue
    await context.setOffline(false)
    await expect.poll(() => backend.operations.length).toBe(1)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
    await selectClass(page, DEMO_SCOPE)
    expect((await inspect(page)).queue[0]).toMatchObject({ op_id: original.op_id, payload: original.payload })
    await button(page, '待送 1').click()
    await expect(connection(page)).toContainText('選了 2 人')
    backend.release()
    await expect.poll(() => backend.operations.length, { timeout: 20_000 }).toBe(2)
    expect(backend.operations[1]).toEqual(backend.operations[0])
    await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
    expect((await inspect(page)).rows.filter(row => row.entity === 'submission' && row.key.task_id === original.payload.task_id)).toHaveLength(2)
    await page.keyboard.press('Escape')
    await context.setOffline(true)
    await fillForm(page, '測試失效', '2026-11-28', 'p.4')
    await chooseSeats(page, [1, 3])
    await page.evaluate(() => window.__pptTest.plaza.updateStudent(3, { enrollment_status: 'archived' }))
    await submit(page).click()
    await expect(form(page).getByRole('alert')).toHaveText('班級資料已更新')
    await expect(field(page, '任務名稱')).toHaveValue('測試失效')
    await expect(field(page, '頁碼')).toHaveValue('p.4')
    expect((await inspect(page)).queue).toEqual([])
  } finally {
    backend.release()
  }
})

for (const [code, reason] of [['NOT_FOUND', '找不到原資料'], ['ENTITY_INACTIVE', '這筆資料已停用']]) {
  test('部分指派整筆拒收後撤除預覽並保留證據 ' + code, async ({ page, context }) => {
    const origin = process.env.PPT_BACKEND_ORIGIN
    expect(new URL(origin).hostname).toBe('127.0.0.1')
    const backend = await controlled(context, origin, { reject: code, rejectFirstOnly: true })
    try {
      await startControlled(page)
      await fillForm(page, '測試部分拒收', '2026-11-28')
      await chooseSeats(page, [1, 3])
      await submit(page).click()
      await expect(task(page, '測試部分拒收')).toContainText('待收 2')
      const assignedCard = page.locator(`[data-ppt-student="${studentIdOf(1)}"]`).first()
      await expect(assignedCard).toHaveAccessibleName(/作業完成數 0\/1/)
      backend.release()
      await expect(result(page)).toHaveText(/需要處理：測試部分拒收/)
      await expect(task(page, '測試部分拒收')).toHaveCount(0)
      await expect(assignedCard).not.toHaveAccessibleName(/作業完成數/)
      const { queue, rows, attention } = await inspect(page)
      expect(queue).toEqual([])
      expect(attention).toMatchObject([{ code, operation: { payload: { assignee_ids: [1, 3].map(studentIdOf) } } }])
      const id = backend.operations[0].payload.task_id
      expect(rows.filter(row => row.key.task_id === id)).toEqual([])
      await page.locator('.ppt-work-topbar').getByRole('button', { name: '要處理 1' }).click()
      await expect(connection(page)).toContainText(reason)
      await expect(connection(page)).toContainText('選了 2 人')
      await page.keyboard.press('Escape')
      await page.evaluate(() => window.__pptTest.studentMode.enter())
      await expect(page.getByRole('radio', { name: '測試部分拒收' })).toHaveCount(0)
      await page.evaluate(() => window.__pptTest.studentMode.leave())
      await page.locator('[data-ppt-function="tasks"]').click()
      await expect(page.getByRole('dialog', { name: '任務總覽' })).not.toContainText('測試部分拒收')
      await page.keyboard.press('Escape')
      await revealWorkFunctions(page)
      await page.locator('[data-ppt-function="history"]:visible').click()
      await page.getByRole('button', { name: '過期任務', exact: true }).click()
      await expect(page.getByRole('dialog', { name: '村莊歷史' })).not.toContainText('測試部分拒收')
      await page.keyboard.press('Escape')
      await fillForm(page, '測試部分重發', '2026-11-28')
      await chooseSeats(page, [2])
      await submit(page).click()
      await expect(result(page)).toContainText('已發布：測試部分重發')
      const after = await inspect(page)
      expect(after.attention).toEqual(attention)
      expect(backend.operations).toHaveLength(2)
      expect(backend.operations[1].payload.assignee_ids).toEqual([studentIdOf(2)])
      expect(after.queue).toEqual([])
    } finally {
      backend.release()
    }
  })
}

test('示範班冷開選部分發布，連線面板重整保留原操作，零後端請求', async ({ page, context }, info) => {
  const origin = process.env.PPT_BACKEND_ORIGIN
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const calls = []
  await context.route(origin + '/api/v2/**', route => { calls.push(new URL(route.request().url()).pathname); return route.abort() })
  await page.clock.setFixedTime(new Date(now))
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.goto('./?demo=1')
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  await expect(opener(page)).toBeEnabled()
  await fillForm(page, '測試部分示範', '2026-11-28')
  await chooseSeats(page, [1, 3])
  await submit(page).click()
  await expect(result(page)).toContainText('發布待送：測試部分示範')
  await expect(task(page, '測試部分示範')).toContainText('待收 2 完成 0/2')
  await expect(page.locator('[data-ppt-student="' + studentIdOf(2) + '"]').first()).toHaveAccessibleName(/作業完成數 0\/2/)
  const [original] = (await inspect(page)).queue
  await button(page, '待送 1').click()
  await expect(connection(page)).toContainText('選了 2 人')
  await page.screenshot({ path: info.outputPath('示範待送.png'), animations: 'disabled' })
  await page.reload()
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  await expect(task(page, '測試部分示範')).toContainText('待收 2 完成 0/2')
  await button(page, '待送 1').click()
  await expect(connection(page)).toContainText('選了 2 人')
  const snapshot = await inspect(page)
  expect(snapshot.queue).toEqual([original])
  expect(snapshot.rows.filter(row => row.key.task_id === original.payload.task_id)).toEqual([])
  expect(calls).toEqual([])
  await writeFile(info.outputPath('示範待送證據.json'), JSON.stringify({ operations: snapshot.queue, backendRequests: calls }, null, 2))
})

test('選人不改防重條件，整份名冊手選仍是部分模式，寫失敗可重試', async ({ page }) => {
  await prepare(page)
  await fillForm(page, '測試同名部分', '2026-11-28', 'p.1')
  await chooseSeats(page, Array.from({ length: 25 }, (_, index) => index + 1))
  await expect(audience(page)).toContainText('選了 25 人')
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value) {
      if (this.name === 'queuedTargets' && window.failPartial) throw new DOMException('測試寫入失敗', 'QuotaExceededError')
      return put.call(this, value)
    }
    window.failPartial = true
  })
  await submit(page).click()
  await expect(form(page).getByRole('alert')).toHaveText('存不進這台裝置')
  expect((await inspect(page)).queue).toEqual([])
  await expect(audience(page)).toContainText('選了 25 人')
  await page.evaluate(() => { window.failPartial = false })
  await submit(page).click()
  await expect(task(page, '測試同名部分 p.1')).toContainText('待收 25')
  await fillForm(page, '測試同名部分', '2026-11-28', 'p.1')
  await chooseSeats(page, [1])
  await submit(page).click()
  await expect(form(page).getByRole('alert')).toHaveText('這份任務已有發布紀錄')
  await field(page, '頁碼').fill('p.2')
  await submit(page).click()
  await expect(task(page, '測試同名部分 p.2')).toContainText('待收 1')
  expect((await inspect(page)).queue.map(op => op.payload.assignee_ids.length)).toEqual([25, 1])
})


test('冷開未讀齊不猜缺列，補齊操作流後兩處匯出維持全班列與舊缺列', async ({ page }) => {
  await prepare(page)
  const date = '2026-11-27'
  const title = '測試歷史部分'
  const legacy = '測試舊任務'
  const assignment = { op_id: 'test-publish-operation', type: 'task.create', class_seq: 3, payload: {
    task_id: 'test-partial-task', assignee_ids: [studentIdOf(1)],
  } }
  const base = { due_on: date, published_on: date, task_type: '作業', voided: false }
  await page.evaluate(async ({ assignment, base, title, legacy, studentId }) => {
    const { studentMode } = window.__pptTest
    const rows = [
      { entity: 'task', key: { task_id: assignment.payload.task_id }, rev: 1, value: { ...base, title } },
      { entity: 'task', key: { task_id: 'test-legacy-task' }, rev: 1, value: { ...base, title: legacy } },
      { entity: 'submission', key: { task_id: assignment.payload.task_id, student_id: studentId }, rev: 1,
        value: { status: 'pending', assignment_active: true } },
    ]
    await studentMode.setClassState({ seenSeq: 3, readSyncedSeq: 2 })
    await studentMode.writeRows(rows)
  }, { assignment, base, title, legacy, studentId: studentIdOf(1) })
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await selectClass(page, DEMO_SCOPE)
  const overviewEntry = page.locator('[data-ppt-function="tasks"]')
  await overviewEntry.click()
  const overview = page.getByRole('dialog', { name: '任務總覽' })
  const partial = overview.locator('[data-task-overview-card]').filter({ hasText: title })
  const historical = overview.locator('[data-task-overview-card]').filter({ hasText: legacy })
  await expect(partial).toContainText('0/1')
  await button(partial, '展開').click()
  await expect(partial.getByText('測試02')).toHaveCount(0)
  await expect(historical).toContainText('0/0')
  await expect(historical).toContainText('載入中')
  await expect(historical).not.toContainText('全員完成')
  const unknownWorkbook = await exportRows(page, partial)
  expect(unknownWorkbook[1]).toEqual([2, '測試02', '', ''])
  await page.evaluate(async assignment => {
    const { studentMode } = window.__pptTest
    await studentMode.writeStream('operations', [assignment])
    await studentMode.setClassState({ readSyncedSeq: 3 })
  }, assignment)
  await expect(historical).toContainText('0/25')
  expect((await exportRows(page, partial))[1]).toEqual([2, '測試02', '沒有這份作業', ''])
  await button(historical, '展開').click()
  await historical.getByRole('button', { name: '2 測試02 待收', exact: true }).click()
  await expect.poll(async () => (await inspect(page)).queue.map(op => op.expect)).toEqual([{ rev: 0 }])
  const expected = await exportRows(page, partial)
  expect(expected[0]).toEqual([1, '測試01', '待收', ''])
  expect(expected).toHaveLength(25)
  await page.keyboard.press('Escape')
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="history"]:visible').click()
  const history = page.getByRole('dialog', { name: '村莊歷史' })
  await history.getByRole('button', { name: '過期任務', exact: true }).click()
  const historyCard = history.locator('[data-history-card]').filter({ hasText: title })
  expect(await exportRows(page, historyCard)).toEqual(expected)
})

async function exportRows(page, card) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(card, '匯出').click()])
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
  return sheet.getRows(4, sheet.rowCount - 3).map(row => [1, 2, 3, 4].map(cell => row.getCell(cell).value ?? ''))
}

test('補驗封存時已開發布表單保留三欄，鍵盤送出零操作', async ({ page, context }) => {
  await prepare(page)
  await context.setOffline(true)
  await fillForm(page, '測試封存前的作業', '2026-11-28', 'p.12')
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({
    classSummary: { status: 'archived' }, classSummaryRev: 8,
  }))
  await expect(submit(page)).toBeDisabled()
  await expect(form(page).getByRole('alert')).toHaveText('這個班已封存，不能再記')
  await expect(field(page, '任務名稱')).toHaveValue('測試封存前的作業')
  await expect(field(page, '頁碼')).toHaveValue('p.12')
  await expect(field(page, '截止日')).toHaveValue('2026-11-28')
  await field(page, '任務名稱').press('Enter')
  await form(page).evaluate(node => node.requestSubmit())
  expect((await inspect(page)).queue).toEqual([])
  await form(page).getByRole('button', { name: '取消', exact: true }).click()
  await expect(opener(page)).toBeDisabled()
  await expect(page.getByRole('heading', { name: '今日任務' })).toBeFocused()
})
