import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import { expectCheckinReturn } from './checkin-fixture.js'
import process from 'node:process'
import { writeFile } from 'node:fs/promises'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

const title = '測試作業 甲'
const right = '.ppt-checkin'
const bar = '.ppt-checkin-footer'
const card = (page, seat) => page.locator(`[data-checkin-student="${studentIdOf(seat)}"]`)
const mark = (page, seat) => card(page, seat).locator('.ppt-checkin-card__mark')
const body = (page, name = title) => page.locator('.ppt-today-card__body').filter({ hasText: name })
const btn = (page, name) => page.getByRole('button', { name, exact: true })
const action = (page, name) => page.locator(bar).getByRole('button', { name, exact: true })
const getDrafts = page => page.evaluate(() => window.__pptTest.checkin.drafts())
const getHandoffs = page => page.evaluate(() => window.__pptTest.checkin.handoffs())
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())

async function prepare(page, { width = 1180, height = 820, enter = true } = {}) {
  await page.setViewportSize({ width, height })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.checkin))
  if (enter) await page.evaluate(() => window.__pptTest.demoClass.enter())
  else await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), DEMO_SCOPE)
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

async function seed(page, second = []) {
  return page.evaluate(async ({ title, second }) => {
    const { workPage } = window.__pptTest
    return workPage.seedTodayTasks([{ title }, ...second])
  }, { title, second })
}

async function open(page, name = title) {
  await body(page, name).click()
  await expect(page.getByRole('heading', { name: `點收：${name}` })).toBeFocused()
}

async function seedLegacyExclusion(page, taskId, group) {
  await btn(page, '離開').click()
  await expect(page.locator(right)).toHaveCount(0)
  await page.evaluate(({ scope, taskId, group }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('ppt-revamp')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('checkInDrafts', 'readwrite')
      const store = tx.objectStore('checkInDrafts')
      const read = store.get([scope.accountId, scope.classId, JSON.stringify(['teacher-checkin', taskId])])
      read.onsuccess = () => {
        const record = read.result
        record.draft.excludedGroups.add(group)
        store.put(record)
      }
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }), { scope: DEMO_SCOPE, taskId, group })
}

async function screenshot(page, testInfo, title) {
  await page.screenshot({ path: testInfo.outputPath(`${title}.png`), animations: 'disabled' })
}

test('七次手勢離線點收，二十準時、五缺交，唯一批次與交棒可逐人核對', async ({ page, context }) => {
  await prepare(page)
  const { tasks } = await seed(page)
  await context.setOffline(true)
  await open(page)
  for (const seat of [1, 2, 3, 4, 5]) await mark(page, seat).click()
  await expect.poll(async () => (await getDrafts(page))[0]?.marks.length).toBe(5)
  expect((await inspect(page)).queue).toEqual([])
  await expect(page.locator(bar)).toContainText('其餘 20 人會記準時')
  const complete = action(page, '完成點收')
  await complete.click()
  await expect(page.locator(right)).toHaveCount(0)
  const { queue, attention } = await inspect(page)
  const handoffs = await getHandoffs(page)
  expect(handoffs).toEqual([{
    scope: DEMO_SCOPE, taskId: tasks[0].key.task_id, batchId: queue[0].batch_id,
    operationIds: queue.map(op => op.op_id), studentIds: queue.map(op => op.payload.student_id), kind: 'completed',
  }])
  expect(queue).toHaveLength(25)
  expect(queue.slice(0, 5).map(op => op.payload.status)).toEqual(Array(5).fill('missing'))
  expect(queue.slice(5).map(op => op.payload.status)).toEqual(Array(20).fill('on_time'))
  expect(queue.every(op => op.type === 'submission.set_status' && op.batch_id === queue[0].op_id &&
    (op.payload.status === 'on_time' ? op.payload.only_if_no_proposal === true : !Object.hasOwn(op.payload, 'only_if_no_proposal')))).toBe(true)
  expect(attention).toEqual([])
  expect(await getDrafts(page)).toEqual([])
  await expect(page.getByText('上次點收結果', { exact: true })).toHaveCount(0)
})

test('切任務、選日與重整都保存草稿，換裝置空白，確知作廢只可捨棄', async ({ page, browser, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-11-28T04:00:00Z'))
  await prepare(page)
  const { tasks } = await seed(page, [{ title: '測試作業 乙' }, { title: '測試作業 昨日', dueOn: '2026-11-27' }])
  await open(page)
  await mark(page, 1).click()
  await seedLegacyExclusion(page, tasks[0].key.task_id, 'D')
  await open(page, '測試作業 乙')
  await expect(mark(page, 1)).toHaveAttribute('aria-pressed', 'false')
  await open(page)
  await expect(mark(page, 1)).toHaveAttribute('aria-pressed', 'true')
  const calendar = page.locator('.ppt-journal__title button')
  await calendar.click()
  await page.locator('[data-date="2026-11-27"]').click()
  await expect(page.locator(right)).toHaveCount(0)
  await calendar.click()
  await open(page, '測試作業 昨日')
  await expect(page.locator('.ppt-checkin-head')).toContainText('截止 11/27')
  await mark(page, 2).click()
  await btn(page, '離開').click()
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.checkin))
  await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), DEMO_SCOPE)
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(body(page)).toContainText('點收到一半，已標 1 人')
  await open(page)
  await expect(mark(page, 1)).toHaveAttribute('aria-pressed', 'true')
  await expect(mark(page, 14)).toHaveAttribute('aria-disabled', 'true')
  expect((await getDrafts(page)).find(draft => draft.taskId === tasks[0].key.task_id).excludedGroups).toEqual(['D'])
  await btn(page, '離開').click()
  const other = await browser.newPage({ baseURL })
  try {
    await prepare(other)
    await seed(other)
    await open(other)
    await expect(mark(other, 1)).toHaveAttribute('aria-pressed', 'false')
  } finally {
    await other.close()
  }

  await page.evaluate(taskId => window.__pptTest.today.setTaskFields({ taskId, changes: { voided: true } }), tasks[0].key.task_id)
  await expect(body(page)).toContainText('已作廢｜草稿只能捨棄')
  await open(page)
  await expect(action(page, '完成點收')).toHaveCount(0)
  await action(page, '捨棄草稿').click()
  await expect(body(page)).toHaveCount(0)
  await expect(page.locator('.ppt-today__publish')).toBeFocused()
  expect((await inspect(page)).queue).toEqual([])
})

test('第二分頁持舊世代被擋，舊草稿只鎖排除小隊的未標記，未建成保留更多而預停點收', async ({ page, context }) => {
  await prepare(page)
  const { tasks } = await seed(page)
  await open(page)
  await mark(page, 13).click()
  await seedLegacyExclusion(page, tasks[0].key.task_id, 'D')
  await open(page)
  await expect(mark(page, 14)).toHaveAttribute('aria-disabled', 'true')
  await expect(mark(page, 13)).not.toHaveAttribute('aria-disabled', 'true')
  await mark(page, 13).press('Enter')
  await expect(mark(page, 13)).toHaveAttribute('aria-disabled', 'true')
  await expect.poll(async () => (await getDrafts(page))[0].marks).toEqual([])
  const other = await context.newPage()
  await prepare(other, { enter: false })
  await open(other)
  await mark(page, 1).click()
  await expect.poll(async () => (await getDrafts(page))[0].marks.length).toBe(1)
  await action(other, '完成點收').click()
  await expect(other.getByText('草稿已在別處變更。')).toBeVisible()
  expect((await inspect(page)).queue).toEqual([])
  await action(page, '完成點收').click()
  await expect(page.locator(right)).toHaveCount(0)
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(21)
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
  await expect(body(page)).toBeDisabled()
  await expect(page.locator('.ppt-today-card__more').first()).toBeEnabled()
})

test('真護照回焦，別處直記更新版本與草稿，完成時不覆蓋', async ({ page }) => {
  await prepare(page)
  const { tasks, submissions } = await seed(page)
  const taskId = tasks[0].key.task_id
  await open(page)
  const passport = card(page, 1).getByRole('button', { name: /護照/ })
  await passport.click()
  await expect(page.getByRole('tab', { name: '編輯資料' })).toBeVisible()
  await expect(page.getByRole('dialog').getByText(title, { exact: true })).toBeVisible()
  await expect(page.locator(bar)).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(passport).toBeFocused()
  await expect(page.locator(bar)).toBeVisible()
  await mark(page, 1).press('Space')
  await mark(page, 3).press('Enter')
  await page.evaluate(async rows => window.__pptTest.studentMode.writeRows(rows),
    submissions.slice(1, 3).map(row => ({ ...row, rev: 2, value: { status: 'late', assignment_active: true } })))
  await expect(mark(page, 3)).toContainText('剛被改過')
  await expect(mark(page, 3)).toHaveAttribute('aria-pressed', 'false')
  await expect(mark(page, 2)).toHaveAccessibleName(/遲交/)
  await expect.poll(() => page.evaluate(() => window.__pptTest.checkin.events().map(event => event.kind).sort()))
    .toEqual(['changed', 'changed'])
  await expect(page.locator('.ppt-bell__trigger')).toHaveCount(0)
  expect((await inspect(page)).queue).toEqual([])
  await action(page, '完成點收').click()
  await expect(page.locator(right)).toHaveCount(0)
  const operations = (await inspect(page)).queue.filter(op => op.type === 'submission.set_status')
  expect(operations).toHaveLength(23)
  expect(operations.some(op => [studentIdOf(2), studentIdOf(3)].includes(op.payload.student_id))).toBe(false)
  expect(operations[0].payload).toEqual({ task_id: taskId, student_id: studentIdOf(1), status: 'missing' })
})

test('完成列摘要隨標記更新，捲動維持摘要與標記', async ({ page }) => {
  await prepare(page)
  await seed(page)
  await open(page)
  const summary = page.locator('.ppt-checkin-footer__summary')
  await expect(summary).toContainText('已標 0 人')
  await mark(page, 1).click()
  await expect(mark(page, 1)).toHaveAttribute('aria-pressed', 'true')
  await expect(summary).toContainText('已標 1 人')
  await expect(summary).toContainText('其餘 24 人會記準時')
  await page.evaluate(() => window.scrollBy(0, 160))
  await expect(summary).toBeVisible()
  await expect(summary).toContainText('已標 1 人')
  await mark(page, 1).click()
  await expect(summary).toContainText('已標 0 人')
})

test('學生已直記準時免再點，護照可進原作業，快速完成只送一次', async ({ page }) => {
  await prepare(page, { width: 390, height: 844 })
  const { submissions } = await seed(page)
  await page.evaluate(row => window.__pptTest.studentMode.writeRows([row]), {
    ...submissions[0], rev: 2, value: { status: 'on_time', assignment_active: true },
  })
  await open(page)
  await expect(mark(page, 1)).toContainText('準時')
  await expect(mark(page, 1)).toHaveAttribute('aria-disabled', 'true')
  const passport = card(page, 1).getByRole('button', { name: /護照/ })
  await passport.click()
  await expect(page.getByRole('dialog').getByText(title, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(passport).toBeFocused()
  expect(await page.locator(bar).evaluate(node => node.offsetHeight)).toBeLessThanOrEqual(120)
  await action(page, '完成點收').dblclick()
  await expect(page.locator(right)).toHaveCount(0)
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(24)
  expect(queue.every(op => op.payload.student_id !== studentIdOf(1))).toBe(true)
  expect((await getHandoffs(page)).length).toBe(1)
})

test('未能寫入草稿時不能離開，復原後重按可保存，未建成立即停用完成', async ({ page }) => {
  await prepare(page)
  await seed(page)
  await open(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value) {
      if (this.name === 'checkInDrafts' && value.draft.marks.size && document.body.dataset.failDraft === 'yes') {
        throw new DOMException('測試寫入失敗', 'QuotaExceededError')
      }
      return put.call(this, value)
    }
    document.body.dataset.failDraft = 'yes'
  })
  await mark(page, 1).click()
  await expect(page.getByText('草稿未能儲存在這台裝置。')).toBeVisible()
  await btn(page, '離開').click()
  await expect(mark(page, 1)).toHaveAttribute('aria-pressed', 'true')
  expect((await getDrafts(page))[0].marks).toEqual([])
  await page.evaluate(() => { delete document.body.dataset.failDraft })
  await btn(page, '離開').click()
  await expect(page.locator(right)).toHaveCount(0)
  await open(page)
  await expect(mark(page, 1)).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
  await expect(action(page, '完成點收')).toBeDisabled()
  await expect(mark(page, 1)).toHaveAttribute('aria-disabled', 'true')
  expect((await inspect(page)).queue).toEqual([])
})

const layout = [
  { width: 1180, height: 820, columns: 4 },
  { width: 1440, height: 900, columns: 4 },
  { width: 390, height: 844, columns: 3 },
]
const positions = page => page.evaluate(() => Object.fromEntries([
  '.ppt-header', '.ppt-board h2', '.ppt-today__title', '.ppt-today-card',
].map(selector => {
  const node = document.querySelector(selector)
  const rect = node?.getBoundingClientRect()
  return [selector, rect ? [rect.x + window.scrollX, rect.y + window.scrollY] : null]
})))

const auditText = page => page.locator('.ppt-checkin, .ppt-checkin-task, .ppt-checkin-task-message').evaluateAll(roots => {
  const rgba = value => value.match(/[\d.]+/g).map(Number)
  const luminance = rgb => rgb.slice(0, 3).map(component => {
    const value = component / 255
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
  }).reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0)
  const readings = []
  for (const root of roots) {
    for (const node of [root, ...root.querySelectorAll('*')]) {
      const ownText = [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.textContent.trim()).join('')
      const icon = node.classList.contains('ppt-line-icon')
      if ((!ownText && !icon) || !node.getClientRects().length || node.closest('[aria-hidden="true"]:not(svg), .ppt-checkin-live')) continue
      const style = getComputedStyle(node)
      let background = [255, 255, 255]
      for (let parent = node; parent; parent = parent.parentElement) {
        const candidate = rgba(getComputedStyle(parent).backgroundColor)
        if ((candidate[3] ?? 1) === 1) { background = candidate; break }
      }
      const rgb = [luminance(rgba(style.color)), luminance(background)].sort((a, b) => b - a)
      readings.push({ text: ownText || node.parentElement.textContent, ratio: (rgb[0] + .05) / (rgb[1] + .05),
        font: !icon ? parseFloat(style.fontSize) : null })
    }
  }
  return readings
})

for (const { width, height, columns } of layout) {
  test(`版面取證 ${width}×${height}，卡高、點擊區、固定列、狀態及普通定位`, async ({ page }, testInfo) => {
    await prepare(page, { width, height })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { tasks, submissions } = await seed(page)
    const taskId = tasks[0].key.task_id
    await expect(body(page)).toBeVisible()
    const before = await positions(page)
    await screenshot(page, testInfo, '01-平常')
    await open(page)
    if (width !== 390) await page.evaluate(() => window.scrollTo(0, 0))
    await screenshot(page, testInfo, '02-全待收')
    const beforeCalendar = await positions(page)
    const calendar = page.locator('.ppt-journal__title button')
    await calendar.evaluate(node => node.click())
    await expect(page.getByRole('dialog', { name: '月曆' })).toBeVisible()
    const expandedPositions = await positions(page)
    if (width < 1024) {
      expect(expandedPositions['.ppt-header']).toEqual(beforeCalendar['.ppt-header'])
      for (const selector of ['.ppt-board h2', '.ppt-today__title', '.ppt-today-card']) {
        if (!beforeCalendar[selector]) {
          expect(expandedPositions[selector]).toBeNull()
          continue
        }
        expect(expandedPositions[selector][0]).toBe(beforeCalendar[selector][0])
        expect(expandedPositions[selector][1]).toBeGreaterThan(beforeCalendar[selector][1])
      }
    } else {
      expect(expandedPositions).toEqual(beforeCalendar)
    }
    await calendar.evaluate(node => node.click())
    expect(await positions(page)).toEqual(beforeCalendar)
    const measures = await page.locator(right).evaluate(root => {
      const bar = root.querySelector('.ppt-checkin-footer')
      const cards = [...root.querySelectorAll('.ppt-checkin-card')]
      const b = bar.getBoundingClientRect()
      const first = cards[0].getBoundingClientRect()
      const buttons = [...root.querySelectorAll('button')].filter(node => node.offsetWidth && node.offsetHeight)
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        card: first.toJSON(),
        avatar: cards[0].querySelector('.ppt-avatar').getBoundingClientRect().toJSON(),
        bar: b.toJSON(), reserved: getComputedStyle(root).paddingBottom,
        minimumTarget: Math.min(...buttons.map(node => Math.min(node.offsetHeight, node.offsetWidth))),
        columns: getComputedStyle(cards[0].parentElement).gridTemplateColumns.split(' ').length,
        widths: ['.ppt-work-col--journal', '.ppt-work-col--today', '.ppt-work-col--plaza']
          .map(selector => root.closest('.ppt-work-page').querySelector(selector)?.getBoundingClientRect().width ?? null),
        safeAreaInset: getComputedStyle(bar).paddingBottom,
        firstScreen: cards.filter(node => {
          const box = node.getBoundingClientRect()
          return box.top >= 0 && box.bottom <= b.top
        }).length,
        motion: getComputedStyle(cards[0]).animationName,
      }
    })
    const avatarSize = width === 390 ? 29 : 32
    const cardHeight = width === 390 ? 67 : 106
    expect({
      overflow: measures.overflow, cardHeight: measures.card.height,
      avatar: [measures.avatar.width, measures.avatar.height], columns: measures.columns, motion: measures.motion,
    }).toEqual({ overflow: 0, cardHeight, avatar: [avatarSize, avatarSize], columns, motion: 'none' })
    if (width === 390) {
      expect(measures.minimumTarget).toBeGreaterThanOrEqual(44)
    } else {
      const targets = page.locator(right).locator('button:visible')
      expect(await targets.evaluateAll(undersizedControls)).toEqual([])
      expect(await targets.evaluateAll(buttons => Math.min(...buttons.map(node => node.offsetHeight)))).toBe(36)
    }
    expect(parseFloat(measures.reserved)).toBe(width === 390 ? measures.bar.height + 16 : 0)
    if (width === 390) expect(measures.firstScreen).toBeGreaterThanOrEqual(3)
    else expect(measures.firstScreen).toBe(12)
    expect(measures.bar.height).toBe(width === 390 ? 116 : 99)
    expect(await positions(page)).toEqual(before)
    await page.evaluate(async ({ taskId, submissions }) => {
      const { studentMode, plaza, workPage } = window.__pptTest
      const values = ['on_time', 'late', 'leave', 'exempt', 'makeup', 'missing']
      await studentMode.writeRows(values.map((status, index) => ({
        ...submissions[index + 1], rev: 2, value: { status, assignment_active: true },
      })))
      await studentMode.writeRows([{ ...submissions[7], rev: 2, value: { status: 'pending', assignment_active: false } }])
      await plaza.updateStudent(1, { name: '測試超長姓名甲乙丙丁戊' })
      await workPage.setSubmissionStatus({ taskId, studentId: submissions[11].key.student_id, status: 'on_time' })
      await studentMode.writeRows([{ entity: 'rule', key: { rule_id: '測試扣分' }, rev: 3,
        value: { kind: 'event', event: 'submission.missing', disabled: false, amount: -23 } }])
    }, { taskId, submissions })
    await expect(mark(page, 2)).toContainText('準時')
    await mark(page, 1).click()
    await expect(mark(page, 1)).toContainText('缺交')
    const styled = await auditText(page)
    await screenshot(page, testInfo, '03-各種狀態')
    const nameGeometry = () => card(page, 1).locator('.ppt-checkin-card__name').evaluate(node => ({
      width: node.clientWidth, visible: node.clientHeight, required: node.scrollHeight,
      target: node.closest('button').offsetWidth,
    }))
    await mark(page, 1).scrollIntoViewIfNeeded()
    const longName = { current: await nameGeometry() }
    if (width === 390 && longName.current.required > longName.current.visible) {
      const alternative = await page.addStyleTag({ content: '.ppt-checkin-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }' })
      longName.two = await nameGeometry()
      await screenshot(page, testInfo, '17-兩欄對照')
      await alternative.evaluate(node => node.remove())
    }
    await mark(page, 10).click()
    await expect(mark(page, 10)).toContainText('缺交')
    await screenshot(page, testInfo, '04-本輪標記')
    await page.evaluate(row => window.__pptTest.studentMode.writeRows([{
      ...row, rev: 2, value: { status: 'leave', assignment_active: true },
    }]), submissions[9])
    await expect(mark(page, 10)).toContainText('剛被改過')
    await screenshot(page, testInfo, '05-剛被改過')
    await mark(page, 13).click()
    await expect(page.locator(right).getByRole('switch')).toHaveCount(0)
    await expect(mark(page, 14)).not.toHaveAttribute('aria-disabled', 'true')
    await screenshot(page, testInfo, '06-小隊一同點收')
    await mark(page, 25).click()
    const locked = await auditText(page)
    await expect(mark(page, 25)).toHaveAttribute('aria-pressed', 'true')
    await mark(page, 25).focus()
    const lastVisible = await card(page, 25).evaluate(node => {
      const box = node.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= document.querySelector('.ppt-checkin-footer').getBoundingClientRect().top
    })
    expect(lastVisible).toBe(true)
    await screenshot(page, testInfo, '07-待分配也可點收')
    const beforeSummary = await positions(page)
    await expect(page.locator(bar)).toContainText('已標 3 人')
    await expect(page.locator(bar).getByText(/^預估扣：/u)).toHaveText('預估扣：缺交 3 人 共 69 積分')
    expect(await positions(page)).toEqual(beforeSummary)
    await screenshot(page, testInfo, '08-完成列摘要')
    await expect(action(page, '完成點收')).toBeEnabled()
    await expect(action(page, '確定送出')).toHaveCount(0)
    await screenshot(page, testInfo, '09-無二次確認')
    await card(page, 1).getByRole('button', { name: /護照/ }).click()
    await expect(page.getByRole('tab', { name: '任務' })).toBeVisible()
    await expect(page.locator(bar)).toBeHidden()
    await screenshot(page, testInfo, '10-護照讓位')
    await page.keyboard.press('Escape')
    const beforePanel = await positions(page)
    await expect(page.locator('[data-ppt-bell-slot]')).toHaveCount(0)
    await screenshot(page, testInfo, '11-護照回焦後')
    expect(await positions(page)).toEqual(beforePanel)
    await btn(page, '離開').click()
    await expect(body(page)).toBeFocused()
    await screenshot(page, testInfo, '12-草稿入口')
    await open(page)
    await expect(mark(page, 1)).toHaveAttribute('aria-pressed', 'true')
    await screenshot(page, testInfo, '13-續收')
    if (width === 390) {
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: window.innerHeight - 240 })
        window.visualViewport.dispatchEvent(new Event('resize'))
      })
      await expect(page.locator(bar)).toBeHidden()
      await screenshot(page, testInfo, '16-模擬軟鍵盤')
      await page.evaluate(() => {
        delete window.visualViewport.height
        window.visualViewport.dispatchEvent(new Event('resize'))
      })
      await expect(page.locator(bar)).toBeVisible()
    }
    await page.evaluate(taskId => window.__pptTest.today.setTaskFields({ taskId, changes: { voided: true } }), taskId)
    await expect(action(page, '捨棄草稿')).toBeVisible()
    await screenshot(page, testInfo, '14-已作廢')
    await action(page, '捨棄草稿').click()
    await seed(page)
    await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
    await expect(body(page)).toBeDisabled()
    await screenshot(page, testInfo, '15-未建成')
    const unavailable = await auditText(page)
    const readings = [...styled, ...locked, ...unavailable]
    const lowestContrast = readings.sort((a, b) => a.ratio - b.ratio)[0]
    const smallestText = Math.min(...readings.flatMap(item => item.font == null ? [] : [item.font]))
    await writeFile(testInfo.outputPath('版面量測.json'), JSON.stringify({
      width, height, before, measures, lowestContrast, smallestText, lastVisible, longName,
    }, null, 2))
    expect(lowestContrast.ratio, JSON.stringify(lowestContrast)).toBeGreaterThanOrEqual(4.5)
    expect(smallestText).toBeGreaterThanOrEqual(12)
  })
}

for (const width of [1024, 820, 1175, 1163]) {
  test(`${width} 寬點收可操作且無水平溢出`, async ({ page }) => {
    await prepare(page, { width })
    await seed(page)
    await open(page)
    await mark(page, 25).click()
    await expect(mark(page, 25)).toHaveAttribute('aria-pressed', 'true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    await action(page, '完成點收').click()
    await expect(page.locator(right)).toHaveCount(0)
  })
}

for (const [width, height] of [[820, 1180], [390, 844]]) {
  test(`${width}×${height} 進入點收時首排點收鈕可直接按`, async ({ page }) => {
    await prepare(page, { width, height })
    await seed(page)
    await open(page)
    const position = await mark(page, 1).evaluate(node => {
      const rect = node.getBoundingClientRect()
      const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return { hit: node.contains(target), target: target?.className, sectionTop: node.closest('.ppt-checkin').getBoundingClientRect().top }
    })
    expect(position, JSON.stringify(position)).toMatchObject({ hit: true })
    expect(Math.abs(position.sectionTop)).toBeLessThanOrEqual(1)
  })
}

test('受控送出器逐人收據：自動準時遇學生先成立進需要處理，明確標記正常收據', async ({ page, context }, testInfo) => {
  const origin = process.env.PPT_BACKEND_ORIGIN
  test.skip(!origin, '需要指定本機受控收據位址')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const operations = []
  const receipts = []
  const rows = []
  let releaseReceipts
  const holdReceipts = new Promise(resolve => { releaseReceipts = resolve })
  const serverTime = new Date().toISOString()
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
    const batch = request.ops.map(op => {
      operations.push(op)
      const { task_id, student_id, status } = op.payload
      const base = { op_id: op.op_id, op_type: op.type, replayed: false, changes: [], warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
      const previous = { status: 'pending', assignment_active: true }
      if (student_id === studentIdOf(2)) {
        return { ...base, status: 'rejected', code: 'STALE_STATE', class_seq: null, committed_at: null,
          current: { rev: 2, value: { ...previous, status: 'late' } } }
      }
      const change = { entity: 'submission', key: { task_id, student_id }, rev: 2, prev_rev: 1, prev_value: previous,
        last_op_id: op.op_id, value: { status, assignment_active: true } }
      rows.push(change)
      return { ...base, status: 'committed', code: 'OK', class_seq: ++sequence, committed_at: serverTime, changes: [change] }
    })
    receipts.push(...batch)
    await holdReceipts
    return respond({ server_time: serverTime, class_seq: sequence, receipts: batch })
  })
  await prepare(page)
  await seed(page)
  await page.evaluate(() => window.__pptTest.board.loadConfirmed({ rows: [], token: 'a'.repeat(64) }))
  await open(page)
  await mark(page, 1).click()
  expect(operations).toEqual([])
  await action(page, '完成點收').click()
  try {
    await expectCheckinReturn(page, body(page))
  } finally {
    releaseReceipts()
  }
  await expect.poll(() => operations.length).toBe(25)
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
  const state = await inspect(page)
  const rejected = receipts.find(receipt => receipt.code === 'STALE_STATE')
  expect(state.attention.map(record => [record.operation.op_id, record.code])).toEqual([[rejected.op_id, 'STALE_STATE']])
  await expectCheckinReturn(page, body(page))
  const attention = page.locator('[data-banner="issue"]')
  await expect(attention).toContainText('有 1 則需要處理')
  await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('要處理 1')
  await attention.getByRole('button', { name: '查看' }).click()
  await expect(page.getByRole('dialog', { name: '連線與待送' })).toBeVisible()
  expect((await getHandoffs(page))[0].operationIds).toEqual(operations.map(op => op.op_id))
  expect(operations.find(op => op.op_id === rejected.op_id).payload.only_if_no_proposal).toBe(true)
  expect(state.rows.filter(row => row.entity === 'submission' && row.value.status === 'on_time')).toHaveLength(23)
  await writeFile(testInfo.outputPath('送出及收據.json'), JSON.stringify({ operations, receipts, attention: state.attention }, null, 2))
})

test('常駐捲軸保留 17 像素後兩桌面寬每隊一列四張，四字姓名完整', async ({ page }) => {
  await prepare(page)
  await seed(page)
  await page.evaluate(() => window.__pptTest.plaza.updateStudent(5, { group_key: 'A', name: '晨曦松果' }))
  await open(page)
  await page.addStyleTag({ content: 'html { overflow-y: scroll; scrollbar-gutter: stable } html::-webkit-scrollbar { width: 17px }' })
  for (const width of [1180, 1440]) {
    await page.setViewportSize({ width, height: 820 })
    await expect.poll(() => page.evaluate(() => {
      const first = document.querySelector('.ppt-checkin-grid')
      const y = first.children[0].getBoundingClientRect().top
      const name = [...first.querySelectorAll('.ppt-checkin-card__name')].find(node => node.textContent === '晨曦松果')
      return [window.innerWidth - document.documentElement.clientWidth,
        [...first.children].filter(node => node.getBoundingClientRect().top === y).length,
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        Boolean(name && name.scrollWidth <= name.clientWidth)]
    })).toEqual([17, 4, 0, true])
  }
})

for (const width of [1180, 390]) {
  test(`${width} 寬七次點擊完成，常駐列四鍵與草稿選單`, async ({ page, context }) => {
    await prepare(page, { width })
    const newTask = '測試作業 乙'
    const { tasks, submissions } = await seed(page, [{ title: newTask }])
    const firstSubmissions = submissions.filter(row => row.key.task_id === tasks[0].key.task_id)
    await page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows), firstSubmissions.slice(20).map(row => ({
      ...row, rev: row.rev + 1, value: { ...row.value, status: 'on_time' },
    })))
    await context.setOffline(true)
    await open(page)
    await mark(page, 5).click()
    await action(page, '遲交').click()
    await mark(page, 8).click()
    await action(page, '請假').click()
    await mark(page, 13).click()
    await expect(page.locator(bar)).toContainText('已標 3 人')
    await expect(page.locator(bar)).toContainText('其餘 17 人會記準時')
    await expect(page.locator(bar).getByRole('button')).toHaveText(['缺交', '遲交', '請假', '完成點收'])
    await expect(page.locator(right).getByRole('switch')).toHaveCount(0)
    const geometry = await page.locator(bar).evaluate(element => {
      const buttons = [...element.querySelectorAll('button')].map(button => button.getBoundingClientRect())
      return {
        heights: buttons.map(({ height }) => height),
        rows: new Set(buttons.map(({ top }) => Math.round(top))).size,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })
    expect(await page.locator(bar).getByRole('button').evaluateAll(undersizedControls)).toEqual([])
    const buttonHeight = width === 390 ? 44 : 36
    expect(geometry.heights).toEqual(Array(4).fill(buttonHeight))
    expect(geometry.rows).toBe(1)
    expect(geometry.overflow).toBe(0)
    await action(page, '完成點收').click()
    await expectCheckinReturn(page, body(page))
    await body(page).click()
    await expect(page.locator('.ppt-checkin-result')).toBeVisible()
    expect((await inspect(page)).queue).toHaveLength(20)
    await open(page, newTask)
    await body(page, newTask).locator('..').getByRole('button', { name: '更多' }).click()
    const discard = page.getByRole('menuitem', { name: '捨棄草稿' })
    await expect(discard).toBeVisible()
    await discard.click()
    await expect(page.locator(right)).toHaveCount(0)
    expect(await getDrafts(page)).toEqual([])
  })
}

test('學生直記和別處已改時一次完成，明細留下沒送出的原因', async ({ page, context }) => {
  await prepare(page)
  const { submissions } = await seed(page)
  await context.setOffline(true)
  await open(page)
  await page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows),
    submissions.slice(1, 3).map(row => ({ ...row, rev: 2, value: { status: 'late', assignment_active: true } })))
  await expect(mark(page, 3)).toContainText('剛被改過')
  await action(page, '完成點收').click()
  const result = page.locator('.ppt-checkin-result')
  await expect(result).toBeVisible()
  expect((await inspect(page)).queue).toHaveLength(23)
  await result.getByRole('button', { name: '展開逐筆' }).click()
  const details = page.getByRole('dialog', { name: '點收明細' })
  await expect(details.getByRole('row').filter({ hasText: '測試02' })).toContainText('沒送出')
  await expect(details.getByRole('row').filter({ hasText: '測試02' })).toContainText('點收時已被別處修改')
  await expect(details.getByRole('row').filter({ hasText: '測試03' })).toContainText('點收時已被別處修改')
})

test('草稿所有待收都被別處改過時顯示原因並保留原稿，零操作', async ({ page, context }) => {
  await prepare(page)
  const { submissions } = await seed(page)
  await context.setOffline(true)
  await open(page)
  await mark(page, 1).click()
  await page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows), submissions.map(row => ({
    ...row, rev: 2, value: { ...row.value, status: 'on_time' },
  })))
  await expect(mark(page, 1)).toContainText('剛被改過')
  const drafts = await getDrafts(page)
  await action(page, '完成點收').click()
  await expect(page.locator(bar).getByRole('status')).toContainText('這輪沒送出：點收時已被別處修改。')
  expect((await inspect(page)).queue).toEqual([])
  expect(await getDrafts(page)).toEqual(drafts)
  await expect(page.locator('.ppt-checkin-result')).toHaveCount(0)
})

test('只有別處已改一人時仍主動打開原輪結果與略過原因', async ({ page, context }) => {
  await prepare(page)
  const { submissions } = await seed(page)
  await context.setOffline(true)
  await open(page)
  await page.evaluate(row => window.__pptTest.studentMode.writeRows([row]), {
    ...submissions[0], rev: 2, value: { status: 'late', assignment_active: true },
  })
  await expect(mark(page, 1)).toContainText('剛被改過')
  await action(page, '完成點收').click()
  const result = page.locator('.ppt-checkin-result')
  await expect(result).toBeVisible()
  await expect(page.locator('.ppt-plaza[data-checkin-round]')).toBeVisible()
  await result.getByRole('button', { name: '展開逐筆' }).click()
  const row = page.getByRole('dialog', { name: '點收明細' }).getByRole('row').filter({ hasText: '測試01' })
  await expect(row).toContainText('點收時已被別處修改')
  expect((await inspect(page)).queue).toHaveLength(24)
})

test('只有待送回平常廣場，點作業卡才看到同一輪', async ({ page, context }) => {
  await prepare(page)
  await seed(page)
  await context.setOffline(true)
  await open(page)
  await action(page, '完成點收').click()
  await expectCheckinReturn(page, body(page))
  const before = await inspect(page)
  expect(before.queue).toHaveLength(25)
  expect(before.attention).toEqual([])
  await body(page).click()
  await expect(page.locator('.ppt-checkin-result')).toContainText('25 筆待送')
  expect((await inspect(page)).queue).toEqual(before.queue)
})

test('無人可標時點卡開現況，零送出且草稿不變', async ({ page, context }) => {
  await prepare(page)
  const { submissions } = await seed(page)
  await context.setOffline(true)
  await page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows), submissions.map(row =>
    ({ ...row, rev: 2, value: { ...row.value, status: 'on_time' } })))
  const drafts = await getDrafts(page)
  await body(page).click()
  await expect(page.locator('.ppt-plaza[data-task-overview]')).toContainText(`現況｜${title}`)
  await expect(page.locator(right)).toHaveCount(0)
  await expect(page.locator('.ppt-plaza')).toBeVisible()
  await expect(page.locator('.ppt-checkin-result')).toHaveCount(0)
  await expect(page.locator('.ppt-plaza[data-checkin-round]')).toHaveCount(0)
  await btn(page.locator('.ppt-plaza'), '關掉').click()
  await expect(body(page)).toBeFocused()
  expect((await inspect(page)).queue).toEqual([])
  expect(await getHandoffs(page)).toEqual([])
  expect(await getDrafts(page)).toEqual(drafts)
})

test('送出交易碰到資料變更時自動重讀，提示再按一次完成點收', async ({ page, context }) => {
  await prepare(page)
  const { submissions } = await seed(page)
  await context.setOffline(true)
  await open(page)
  await page.evaluate(({ task_id, student_id }) => {
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      const request = getAll.apply(this, args)
      if (this.name !== 'confirmedRows' || this.transaction.mode !== 'readwrite' ||
          !this.transaction.objectStoreNames.contains('checkInHistory')) return request
      IDBObjectStore.prototype.getAll = getAll
      request.addEventListener('success', () => {
        const rows = request.result
        const row = rows.find(row => row.entity === 'submission' && row.key.task_id === task_id && row.key.student_id === student_id)
        row.rev++
        row.value.status = 'late'
        Object.defineProperty(request, 'result', { value: rows })
      }, { once: true })
      return request
    }
  }, submissions[0].key)
  await action(page, '完成點收').click()
  await expect(page.locator(bar).getByRole('status')).toContainText('點收資料剛更新，請再按一次完成點收。')
  expect((await inspect(page)).queue).toEqual([])
  await action(page, '完成點收').click()
  await expectCheckinReturn(page, body(page))
  await body(page).click()
  await expect(page.locator('.ppt-checkin-result')).toBeVisible()
  expect((await inspect(page)).queue).toHaveLength(25)
})

test('點收卡與結果卡只在同份作業提供下拉，選擇不送出', async ({ page, context }) => {
  await prepare(page)
  const { tasks } = await seed(page, [{ title: '測試作業 乙' }])
  const [assignment, other] = tasks.map(task => page.locator('.ppt-passport [data-task-id="' + task.key.task_id + '"]'))
  await open(page)
  await card(page, 1).getByRole('button', { name: /護照/ }).click()
  await expect(assignment.getByRole('combobox', { name: '改狀態' })).toBeVisible()
  await expect(other.getByRole('button')).toHaveCount(7)
  await context.setOffline(true)
  await assignment.getByRole('combobox').selectOption('late')
  expect((await inspect(page)).queue).toEqual([])
  await page.keyboard.press('Escape')
  expect((await inspect(page)).queue).toEqual([])
  await mark(page, 1).click()
  await action(page, '完成點收').click()
  const result = page.locator('.ppt-checkin-result')
  await expectCheckinReturn(page, body(page))
  await body(page).click()
  await expect(result).toBeVisible()
  const resultCard = page.locator('.ppt-plaza-card').filter({ hasText: '測試01' })
  await expect(resultCard).toContainText('缺交')
  await resultCard.click()
  const select = assignment.getByRole('combobox', { name: '改狀態' })
  await expect(select).toHaveValue('missing')
  const save = assignment.getByRole('button', { name: '儲存狀態' })
  await expect(save).toBeDisabled()
  const before = (await inspect(page)).queue
  await select.selectOption('on_time')
  expect((await inspect(page)).queue).toEqual(before)
  await save.click()
  await expect(assignment).toContainText('待送')
  await expect.poll(async () => (await inspect(page)).queue.filter(op => !before.some(previous => previous.op_id === op.op_id))).toMatchObject([{
    type: 'submission.set_status', payload: { student_id: studentIdOf(1), task_id: tasks[0].key.task_id, status: 'on_time' },
  }])
  await page.keyboard.press('Escape')
  await result.getByRole('button', { name: '關掉' }).click()
  await expect(result).toBeHidden()
  await resultCard.click()
  await expect(assignment.getByRole('combobox')).toHaveCount(0)
  await expect(assignment.getByRole('button')).toHaveCount(7)
})
