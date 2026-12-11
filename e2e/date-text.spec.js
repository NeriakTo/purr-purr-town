import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { inspectHitAreas, undersizedControls } from './appearance-hit-area.js'
import { button, dialog, enterPublish, field, openFunction, openHistory } from './date-field-fixture.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'
import { readLogin } from './teacher-entry-fixture.js'

const { apiOrigin } = readE2eSettings(process.env)

test.use({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce', viewport: { width: 1920, height: 1080 } })

function historyTask(id, due) {
  return {
    entity: 'task', key: { task_id: id }, rev: 1,
    value: { title: '合成任務 ' + id, task_type: '作業', due_on: due, published_on: '2026-11-24', voided: false },
  }
}

async function historyWith(page, data) {
  await page.clock.setFixedTime(new Date('2026-12-02T12:00:00Z'))
  await skipDefaultDemoTasks(page)
  await enterPublish(page)
  await page.evaluate(data => window.__pptTest.board.loadConfirmed(data), data)
  return openHistory(page)
}

test('過期任務卡片與三種日期篩選標頭顯示斜線，保留日期屬性與卡片排序', async ({ page }) => {
  const root = await historyWith(page, {
    rows: [historyTask('01', '2026-11-24'), historyTask('02', '2026-11-25'),
      historyTask('03', '2026-11-28'), historyTask('04', '2026-11-29')],
  })
  const due = root.locator('[data-history-card="04"] time')
  const period = root.locator('.ppt-history__period:not(.ppt-agent-history__scope)')
  const cards = () => root.locator('[data-history-card]').evaluateAll(items => items.map(item => item.dataset.historyCard))
  await expect(due).toHaveAttribute('datetime', '2026-11-29')
  await expect.soft(due).toHaveText('截止 2026/11/29')
  await expect(period).toHaveText('共4份作業')
  expect(await cards()).toEqual(['04', '03', '02', '01'])

  const start = field(root, '起')
  const end = field(root, '迄')
  await start.fill('2026/11/25')
  await expect.soft(period).toHaveText('2026/11/25起截止的作業，共3份')
  expect(await cards()).toEqual(['04', '03', '02'])
  await end.fill('2026/11/28')
  await expect.soft(period).toHaveText('2026/11/25到2026/11/28截止的作業，共2份')
  expect(await cards()).toEqual(['03', '02'])
  await start.fill('')
  await expect.soft(period).toHaveText('截至2026/11/28的作業，共3份')
  expect(await cards()).toEqual(['03', '02', '01'])
})

test('舊版扣分候選顯示台北日期並保留資料日期屬性', async ({ page }) => {
  const taskId = 'legacy-question-date'
  const studentId = studentIdOf(1)
  const root = await historyWith(page, {
    rows: [
      historyTask(taskId, '2026-11-29'),
      { entity: 'submission', key: { task_id: taskId, student_id: studentId }, rev: 1,
        value: { status: 'missing', assignment_active: true } },
    ],
    legacyEffects: [{
      effect_id: 'synthetic-date-effect', task_id: taskId, student_id: studentId, status: 'legacy_unresolved',
      candidates: [{ transaction_id: 'synthetic-date-deduction', reason: '合成扣分', effective_amount: -7,
        effective_at: '2026-11-27T16:00:00Z', default_listed: true }],
    }],
  })
  await button(root, '展開').click()
  await button(root, /測試01.*記成準時/).click()
  const question = page.getByRole('alertdialog', { name: '這是舊版留下的紀錄', exact: true })
  const candidateTime = question.locator('.ppt-history__candidates time')
  await expect(candidateTime).toHaveAttribute('datetime', '2026-11-28')
  await expect(candidateTime).toHaveText('2026/11/28')
  await measureDateText(page, question, '舊版紀錄扣分問題')
})

test.describe('雲端同步到期時間', () => {
  test.use({ timezoneId: 'UTC' })

  test('UTC 裝置顯示台北時間，補零且保留到分鐘', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-01T22:05:09Z'))
    await enterPublish(page)
    const root = await openFunction(page, 'settings', '村莊設定')
    await root.getByRole('tab', { name: '雲端同步', exact: true }).click()
    const panel = root.getByRole('tabpanel', { name: '雲端同步', exact: true })
    const { expiresAt } = await readLogin(page)
    const expected = new Date(Date.parse(expiresAt) + 8 * 60 * 60 * 1000)
      .toISOString().slice(0, 16).replaceAll('-', '/').replace('T', ' ')
    await expect(panel.locator('dt', { hasText: /^到期時間$/ }).locator('+ dd')).toHaveText(expected)
    await measureDateText(page, root, '雲端同步')
  })
})

async function measureDateText(page, root, state) {
  const { width, height } = page.viewportSize()
  const name = state + '-' + width + 'x' + height
  await page.mouse.move(0, 0)
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => {})))
  })

  const small = await page.locator('body').evaluate(node => {
    const small = []
    function collect(element, text, rectangles) {
      const size = Number.parseFloat(getComputedStyle(element).fontSize)
      if (!text || size >= 13 || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
      const visible = [...rectangles].some(rect => {
        const left = Math.max(0, rect.left)
        const right = Math.min(innerWidth, rect.right)
        const top = Math.max(0, rect.top)
        const bottom = Math.min(innerHeight, rect.bottom)
        if (left >= right || top >= bottom) return false
        return [0.2, 0.5, 0.8].some(fraction => {
          const hit = document.elementFromPoint(left + (right - left) * fraction, (top + bottom) / 2)
          return element.contains(hit) || hit?.contains(element)
        })
      })
      if (visible) small.push({ text, element: element.localName, className: element.getAttribute('class') ?? '', size })
    }
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    for (let item = walker.nextNode(); item; item = walker.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(item)
      collect(item.parentElement, item.textContent.replace(/\s+/g, ' ').trim(), range.getClientRects())
    }
    for (const input of node.querySelectorAll('input:not([type="radio"], [type="checkbox"], [type="password"]), textarea, select')) {
      const text = input instanceof HTMLSelectElement ? input.selectedOptions[0]?.textContent : input.value || input.placeholder
      collect(input, text, input.getClientRects())
    }
    return small
  })
  const horizontal = await root.evaluate(node => {
    const scroll = node.querySelectorAll('.ppt-dialog__body, .ppt-history__scroll, .ppt-history__candidates, .ppt-settings__scroll')
    return [document.documentElement, node, ...scroll].filter(element => element.getClientRects().length)
      .map(element => element.scrollWidth - element.clientWidth)
  })
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  const undersized = await root.locator('button:enabled, input:enabled, select:enabled, textarea:enabled, summary').evaluateAll(undersizedControls)
  const text = await page.locator('body').innerText()
  const legacyDates = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []
  const emptyValues = text.match(/null|undefined/g) ?? []
  const data = { state, width, height, small, overlap, outside, undersized, horizontal, legacyDates, emptyValues }

  const measurements = process.env.PPT_DATETEXT_MEASURES
  if (measurements) {
    await mkdir(measurements, { recursive: true })
    await writeFile(join(measurements, name + '.json'), JSON.stringify(data, null, 2) + '\n')
  }
  const screenshots = process.env.PPT_DATETEXT_SHOTS
  if (screenshots) {
    await mkdir(screenshots, { recursive: true })
    await page.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })
  }
  expect.soft(overlap, name + ' 可點範圍相交').toEqual([])
  expect.soft(outside, name + ' 可點範圍超出容器').toEqual([])
  expect.soft(undersized, name + ' 可點尺寸不足').toEqual([])
  expect.soft(horizontal, name + ' 水平捲軸差').toEqual(horizontal.map(() => 0))
  expect.soft(legacyDates, name + ' 可見文字的資料日期').toEqual([])
  expect.soft(emptyValues, name + ' 可見文字的空值').toEqual([])
}

test('量測桌機與平板的過期任務日期', async ({ page }) => {
  const root = await historyWith(page, {
    rows: [historyTask('01', '2026-11-24'), historyTask('02', '2026-11-25'),
      historyTask('03', '2026-11-28'), historyTask('04', '2026-11-29')],
  })
  await field(root, '起').fill('2026/11/25')
  await field(root, '迄').fill('2026/11/29')
  await expect(root.locator('[data-history-card="04"] time')).toBeVisible()
  await measureDateText(page, root, '村莊歷史過期任務')
  await page.setViewportSize({ width: 1180, height: 820 })
  await measureDateText(page, root, '村莊歷史過期任務')
})

const payrollDate = '2026-11-15'
const monthlyJob = 'synthetic-monthly-job'
const dailyJob = 'synthetic-daily-job'
const jobRow = (job_id, title, cycle, seats) => ({
  entity: 'job', key: { job_id }, rev: 1,
  value: { title, cycle, salary: 10, category: '幹部', icon: '📚', assignee_ids: seats.map(studentIdOf), disabled: false },
})
const operationResult = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }

async function connectSample(page, date, rows, { payroll = [], replyToOperation }) {
  await page.context().route(apiOrigin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: date, ...json } })
    if (path.endsWith('/read/classes')) return send({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const full = path.endsWith('/state')
      return send({
        class_id: body.class_id, class_seq: 2, rows, legacy_effects: [], payroll, agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }),
      })
    }
    if (path.endsWith('/ops')) return send(replyToOperation(body.ops[0]))
    return route.abort()
  })
  await page.clock.setFixedTime(new Date(date))
  await skipDefaultDemoTasks(page)
  await enterPublish(page)
  await page.evaluate(async rows => {
    await window.__pptTest.board.loadConfirmed({ rows, class_seq: 2, token: 'a'.repeat(64) })
  }, rows)
}

test('量測桌機與平板的發薪預覽及桌機收據', async ({ page }) => {
  const time = payrollDate + 'T08:00:00Z'
  const rows = [
    ...DEMO_ROWS,
    jobRow(dailyJob, '合成每日職務', 'daily', [1]),
    jobRow(monthlyJob, '合成每月職務', 'monthly', [2]),
  ]
  const payroll = [
    { job_id: dailyJob, pay_date: payrollDate, period: payrollDate, first_day: payrollDate,
      needs_legacy_confirmation: false, paid_students: [{ student_id: studentIdOf(1), paid_on: '2026-11-13' }] },
    { job_id: monthlyJob, pay_date: payrollDate, period: '2026-11', first_day: '2026-11-01',
      needs_legacy_confirmation: false, paid_students: [] },
  ]
  await connectSample(page, time, rows, {
    payroll, replyToOperation: op => ({
      class_seq: 3, receipts: [{
        op_id: op.op_id, replayed: false, status: 'committed', code: 'OK', warnings: [], changes: [],
        class_seq: 3, committed_at: time,
        result: { ...operationResult, skipped: [],
          paid: [{ job_id: monthlyJob, student_id: studentIdOf(2), period: '2026-11', amount: 10 }] },
      }],
    }),
  })
  const settings = await openFunction(page, 'settings', '村莊設定')
  await settings.getByRole('tab', { name: '職務設定', exact: true }).click()
  await button(settings, '發放薪資').click()
  const pay = dialog(page, '發放薪資')
  await expect(pay.getByText('合成每月職務', { exact: true })).toBeVisible()
  await expect(pay.getByText('已發過：合成每日職務', { exact: true })).toBeVisible()
  await expect(pay.getByText('1號 測試01 · 2026/11/13 發過', { exact: true })).toBeVisible()
  await expect(pay.getByText('期別：2026/11/15', { exact: true })).toBeVisible()
  await expect(pay.getByText('期別：2026 年 11 月', { exact: true })).toBeVisible()
  await measureDateText(page, pay, '發薪預覽')
  await page.setViewportSize({ width: 1180, height: 820 })
  await measureDateText(page, pay, '發薪預覽')
  await page.setViewportSize({ width: 1920, height: 1080 })
  await button(pay, '確認發放').click()
  await expect(pay.getByText('已發放 1 人', { exact: true })).toBeVisible()
  await measureDateText(page, pay, '發薪收據')
})

test('量測連線面板的截止日拒收對照表', async ({ page }) => {
  const time = '2026-12-02T12:00:00Z'
  const task = historyTask('synthetic-rejected-date', '2026-12-02')
  task.value.published_on = '2026-12-01'
  task.value.title = '合成改日作業'
  await connectSample(page, time, [...DEMO_ROWS, task], {
    replyToOperation: op => ({
      class_seq: 2, receipts: [{
        op_id: op.op_id, replayed: false, status: 'rejected', code: 'STALE_STATE', warnings: [],
        changes: [], class_seq: null, committed_at: null, result: operationResult,
        current: { rev: 2, value: { ...task.value, due_on: '2026-12-05' },
          actor: { kind: 'teacher', id: 'synthetic-teacher' }, committed_at: time },
      }],
    }),
  })
  const card = page.locator('.ppt-today-card[data-ppt-task="synthetic-rejected-date"]')
  await button(card, '更多').click()
  await page.getByRole('menuitem', { name: '編輯', exact: true }).click()
  const edit = dialog(page, '編輯')
  await field(edit, '截止日').fill('2026/12/04')
  await button(edit, '儲存變更').click()
  await button(page, '要處理 1').click()
  const connection = dialog(page, '連線與待送')
  await expect(connection.getByRole('rowheader', { name: '截止日', exact: true })).toBeVisible()
  await measureDateText(page, connection, '連線面板改截止日被拒')
})
