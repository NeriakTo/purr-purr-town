import { expect, test } from '@playwright/test'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { backend, inspect, member, proposalRow, record, scope, screen, startStudent,
  stopStudent, taskId, taskName, taskRows, villager, work } from './confirmation-fixture.js'
import { passport, taskRow } from './passport-fixture.js'
import { button, changeLogin, intercept, response } from './teacher-entry-fixture.js'

test.use({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })

async function startSignedInStudent(page) {
  // 只讓初設老師密碼前的查詢回傳有效登入。
  await page.route('**/api/v2/auth/session', route => route.fulfill({ json: response() }), { times: 1 })
  await startStudent(page)
}

const operations = wire => wire.batches.flatMap(batch => batch.ops)
const submission = (snapshot, task, seat) => snapshot.rows.find(row => row.entity === 'submission' &&
  row.key.task_id === task && row.key.student_id === studentIdOf(seat))
const balance = (snapshot, seat) => snapshot.rows.find(row => row.entity === 'account' &&
  row.key.student_id === studentIdOf(seat)).value.balance
const taskRadio = (page, name) => screen(page).getByRole('radio', { name, exact: true })
const retiredEntries = page => page.locator('[data-ppt-bell-slot], .ppt-plaza-tile--prop')
const checkinCard = (page, seat) => page.locator('[data-checkin-student="' + studentIdOf(seat) + '"]')
const connection = page => page.getByRole('dialog', { name: '連線與待送' })
const checkin = (page, title = taskName) => page.locator('.ppt-today-card__body').filter({ hasText: title }).click()
const setOnline = (page, online) => page.evaluate(value => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
  window.dispatchEvent(new Event(value ? 'online' : 'offline'))
}, online)

async function correct(page, seat, next) {
  const opener = checkinCard(page, seat).getByRole('button', { name: /護照/ })
  await opener.click()
  const task = taskRow(page, taskId(1))
  await task.getByLabel('改狀態').selectOption(next)
  return { task, opener }
}

test('正式學生改點及收回直接記錄，工作與地圖可讀，開護照零寫入', async ({ page, context }) => {
  const wire = await backend(context)
  await work(page)
  const before = await inspect(page)
  await startSignedInStudent(page)
  await record(page, 1)
  await record(page, 1, { mode: '遲交' })
  await record(page, 2)
  await record(page, 2, { mode: '收回' })
  await stopStudent(page)
  const sent = operations(wire)
  expect(sent.map(op => [op.type, op.payload, op.expect])).toEqual(['missing', 'late', 'missing', 'pending'].map((status, i) =>
    ['submission.set_status', { task_id: taskId(1), student_id: studentIdOf(i < 2 ? 1 : 2), status }, { rev: i % 2 + 1 }]))
  expect(new Set(sent.map(op => op.op_id)).size).toBe(4)
  const saved = await inspect(page)
  expect(submission(saved, taskId(1), 1).value.status).toBe('late')
  expect(submission(saved, taskId(1), 2).value.status).toBe('pending')
  expect(balance(saved, 2)).toBe(balance(before, 2))
  for (const pageName of ['work', 'map']) {
    if (pageName === 'map') await button(page, '回到小鎮地圖').click()
    await expect(retiredEntries(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^通知，/ })).toHaveCount(0)
  }
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  await villager(page, 1).press('Enter')
  await expect(taskRow(page, taskId(1)).locator('.ppt-passport-tag')).toHaveText('遲交')
  await page.keyboard.press('Escape')
  await expect(villager(page, 1)).toBeFocused()
  expect(operations(wire)).toEqual(sent)
  expect((await inspect(page)).queue).toEqual([])
})

test('兩份今日同名作業按 ID 直記，各自收據及逐筆帳務', async ({ page, context }) => {
  const wire = await backend(context, [...taskRows(1), ...taskRows(2), ...taskRows(3, { due: '2026-12-01' })])
  await work(page)
  const original = await inspect(page)
  await startSignedInStudent(page)
  await expect(taskRadio(page, taskName)).toHaveCount(2)
  await taskRadio(page, taskName).first().check()
  await record(page, 1)
  await taskRadio(page, taskName).last().check()
  wire.reject(taskId(2), 2, { code: 'LEGACY_EFFECT_UNRESOLVED' })
  await member(page, 2).click()
  await expect(member(page, 2)).toContainText('沒送成，請告訴老師')
  await record(page, 5)
  await stopStudent(page)
  const sent = operations(wire)
  expect(sent.map(op => op.payload.task_id)).toEqual([taskId(1), taskId(2), taskId(2)])
  expect(sent.map(op => wire.receipts.get(op.op_id).status)).toEqual(['committed', 'rejected', 'committed'])
  const saved = await inspect(page)
  expect(submission(saved, taskId(1), 1).value.status).toBe('missing')
  expect(submission(saved, taskId(2), 2).value.status).toBe('pending')
  expect(submission(saved, taskId(2), 5).value.status).toBe('missing')
  expect(balance(saved, 1)).toBe(balance(original, 1) - 20)
  expect(balance(saved, 2)).toBe(balance(original, 2))
  expect(balance(saved, 5)).toBe(balance(original, 5) - 20)
  expect(saved.attention).toContainEqual(expect.objectContaining({
    op_id: sent[1].op_id, code: 'LEGACY_EFFECT_UNRESOLVED',
    receipt: expect.objectContaining({ status: 'rejected', changes: [] }),
  }))
})

test('護照取消零寫入，以顯示版本保存，另處覆寫時刷新', async ({ page, context }) => {
  const wire = await backend(context)
  await work(page)
  await startSignedInStudent(page)
  for (const seat of [1, 2, 3]) await record(page, seat)
  await stopStudent(page)
  await checkin(page)

  const first = await correct(page, 1, 'leave')
  await page.keyboard.press('Escape')
  await expect(first.opener).toBeFocused()
  expect(operations(wire)).toHaveLength(3)

  const second = await correct(page, 2, 'leave')
  await button(second.task, '儲存狀態').click()
  await expect.poll(() => wire.row(taskId(1), 2).value.status).toBe('leave')
  expect(operations(wire).at(-1)).toMatchObject({ type: 'submission.set_status',
    payload: { task_id: taskId(1), student_id: studentIdOf(2), status: 'leave' }, expect: { rev: 2 } })
  await page.keyboard.press('Escape')

  const third = await correct(page, 3, 'on_time')
  const original = wire.row(taskId(1), 3)
  const newer = { ...original, rev: original.rev + 1, value: { ...original.value, status: 'late' } }
  wire.revise(newer)
  await page.evaluate(({ scope, newer }) => window.__pptTest.studentMode.writeRows([newer], scope), { scope, newer })
  await button(third.task, '儲存狀態').click()
  await expect(passport(page).getByText('資料已更新，請核對變更。')).toBeVisible()
  await expect(third.task.locator('.ppt-passport-checkin__status')).toHaveText('遲交')
  expect((await inspect(page)).queue).toEqual([])
  expect(operations(wire)).toHaveLength(4)
})

for (const limit of [50, 51]) {
  test(`累積 ${limit} 筆正式繳交由一般送出器分批、逐筆對回`, async ({ page, context }) => {
    if (limit === 51) await page.setViewportSize({ width: 390, height: 820 })
    const seed = Array.from({ length: limit }, (_, i) => taskRows(i + 1, { seats: [1] })).flat()
    const wire = await backend(context, seed)
    await work(page)
    await context.setOffline(true)
    const ids = await page.evaluate(async ({ scope, tasks, student }) => {
      const entries = []
      for (const task of tasks) entries.push(await window.__pptTest.studentMode.queueStatus(scope,
        { task_id: task, student_id: student, status: 'on_time' }))
      window.__pptTest.shell.setSyncInputs({ offline: true })
      return entries.map(entry => entry.operation.op_id)
    }, { scope, tasks: Array.from({ length: limit }, (_, index) => taskId(index + 1)), student: studentIdOf(1) })
    expect((await inspect(page)).queue.map(op => op.op_id)).toEqual(ids)
    await expect(retiredEntries(page)).toHaveCount(0)
    expect(await page.locator('html').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
    await context.setOffline(false)
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: false }))
    await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
    expect(wire.batches.map(batch => batch.ops.length)).toEqual(limit === 50 ? [50] : [50, 1])
    expect([...wire.receipts.keys()]).toEqual(ids)
    expect([...wire.receipts.values()].every(receipt => receipt.status === 'committed')).toBe(true)
  })
}

test('離線直記、跨頁回讀及復線按原編號結算', async ({ page, context }) => {
  const wire = await backend(context)
  await work(page)
  await startSignedInStudent(page)
  const other = await context.newPage()
  await other.goto('./')
  await expect(screen(other)).toBeVisible()
  await Promise.all([setOnline(page, false), setOnline(other, false)])
  const release = wire.hold()
  await record(page, 1, { sent: false })
  await expect(member(other, 1)).toContainText('缺交，待送')
  await record(page, 1, { mode: '遲交', sent: false })
  await record(page, 2, { sent: false })
  const queued = (await inspect(page)).queue
  expect(queued[1].expect).toEqual({ after_op: queued[0].op_id })
  expect(operations(wire)).toEqual([])
  await expect(member(other, 1)).toContainText('遲交，待送')
  await expect(screen(other)).toContainText('離線，連線後自動送出')
  await stopStudent(page)
  await expect(screen(other)).toHaveCount(0)
  release()
  await Promise.all([setOnline(page, true), setOnline(other, true)])
  await expect.poll(() => wire.receipts.size).toBe(3)
  expect(operations(wire).map(op => op.op_id)).toEqual(queued.map(op => op.op_id))
  await expect.poll(async () => submission(await inspect(other), taskId(1), 1).value.status).toBe('late')
  await changeLogin(other, null)
  await expect(retiredEntries(page)).toHaveCount(0)
})

test('快速重按同一意圖與回應遺失只沿原操作編號', async ({ page, context }) => {
  const wire = await backend(context)
  await work(page)
  const original = await inspect(page)
  await startSignedInStudent(page)
  wire.loseNext()
  await member(page, 1).evaluate(target => { target.click(); target.click() })
  await expect.poll(() => operations(wire).length).toBe(1)
  const [first] = operations(wire)
  await expect.poll(async () => (await inspect(page)).queue[0]?.lastCode).toBe('RESPONSE_LOST')
  await expect(member(page, 1)).toContainText('缺交，待送')
  await page.reload()
  await expect(member(page, 1)).toContainText('缺交，待送')
  await context.setOffline(true)
  await context.setOffline(false)
  await expect.poll(() => operations(wire).length, { timeout: 15_000 }).toBe(2)
  expect(operations(wire)).toEqual([first, first])
  await expect(screen(page)).toContainText('都送出了')
  expect(balance(await inspect(page), 1)).toBe(balance(original, 1) - 20)
})

for (const width of [1180, 390]) {
  test(`${width} 示範正式入口、護照鍵盤回焦與待送持久化，零後端請求`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 820 })
    const calls = await intercept(context)
    await work(page, { demo: true })
    await startStudent(page)
    await record(page, 1, { sent: false })
    await record(page, 2, { sent: false })
    await stopStudent(page)
    const opener = villager(page, 1)
    await opener.press('Enter')
    await expect(passport(page)).toContainText('缺交')
    await expect(passport(page)).toContainText('待送')
    expect(await passport(page).evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    await expect(page.locator('.ppt-header [data-sync-kind="q"]')).toContainText('待送 2')
    await expect(retiredEntries(page)).toHaveCount(0)
    await page.reload()
    await expect(page.locator('.ppt-header [data-sync-kind="q"]')).toContainText('待送 2')
    expect(calls).toEqual([])
    const snapshot = await page.evaluate(value => window.__pptTest.studentMode.inspect(value), DEMO_SCOPE)
    expect(snapshot.queue.map(op => op.type)).toEqual(['submission.set_status', 'submission.set_status'])
  })
}

test('同一示範班改從一般網址使用，仍須正式收據才能成立', async ({ page, context }) => {
  const calls = await intercept(context)
  await work(page, { demo: true })
  await startStudent(page)
  await page.goto('./')
  await expect(screen(page)).toBeVisible()
  await record(page, 1, { sent: false })
  await stopStudent(page)
  const state = await page.evaluate(value => window.__pptTest.studentMode.inspect(value), DEMO_SCOPE)
  expect(state.queue.map(op => op.type)).toEqual(['submission.set_status'])
  expect(submission(state, state.queue[0].payload.task_id, 1).value.status).toBe('pending')
  expect(state.rows.filter(item => item.entity === 'confirmation')).toEqual([])
  expect(calls).toEqual([])
})

for (const [next, width] of [['leave', 1180], ['late', 390], ['on_time', 1180]]) {
  test(`${width} 學生先成立使老師舊輪拒收，可於護照改成 ${next} 並結一般拒收`, async ({ page, context, browser, baseURL }) => {
    await page.setViewportSize({ width, height: 820 })
    const wire = await backend(context, [...taskRows(1), proposalRow('歷史提議', taskId(1), studentIdOf(2), 'rejected')])
    await work(page)
    const learner = await browser.newContext({ baseURL, timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })
    try {
      await wire.attach(learner)
      const tablet = await learner.newPage()
      await work(tablet)
      await setOnline(page, false)
      const releaseTeacher = wire.hold(body => body.ops.some(op => op.payload.only_if_no_proposal))
      await checkin(page)
      await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
      await expect.poll(async () => (await inspect(page)).queue.length).toBe(5)
      const first = (await inspect(page)).queue[0]
      expect(first.payload.only_if_no_proposal).toBe(true)
      await startSignedInStudent(tablet)
      await record(tablet, 1)
      await record(tablet, 2)
      releaseTeacher()
      await setOnline(page, true)
      await expect.poll(async () => (await inspect(page)).attention.length).toBe(2)
      expect(wire.receipts.get(first.op_id)).toMatchObject({ status: 'rejected', code: 'STALE_STATE' })
      await button(page.locator('[data-banner="issue"]'), '查看').click()
      await expect(connection(page)).toContainText('已有較新的紀錄，可到學生護照修改')
      await expect(connection(page).getByText(/去待確認|知道了並返回/)).toHaveCount(0)
      await page.keyboard.press('Escape')
      const card = villager(page, 1)
      if (!(await card.isVisible())) {
        const seePlaza = page.getByRole('button', { name: /回廣場|回工作/ }).first()
        if (await seePlaza.isVisible()) await seePlaza.click()
      }
      if (await checkinCard(page, 1).isVisible()) {
        const { task } = await correct(page, 1, next)
        await button(task, '儲存狀態').click()
      } else {
        await card.click()
        await taskRow(page, taskId(1)).locator('[data-ppt-status="' + next + '"]').click()
      }
      await expect.poll(() => wire.row(taskId(1), 1).value.status).toBe(next)
      expect(operations(wire).at(-1).expect).toEqual({ rev: 2 })
      expect((await inspect(page)).attention).toHaveLength(2)
      await page.keyboard.press('Escape')
      await button(page.locator('[data-banner="issue"]'), '查看').click()
      const firstIssue = connection(page).locator('.ppt-delivery-details').filter({ hasText: '測試01' })
      await expect(firstIssue).toBeVisible()
      await firstIssue.getByRole('button', { name: /^(不改了|知道了)$/ }).click()
      await expect.poll(async () => (await inspect(page)).attention.map(item => item.operation.payload.student_id))
        .toEqual([studentIdOf(2)])
    } finally {
      await learner.close()
    }
  })
}
