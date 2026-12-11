import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import { expectCheckinReturn } from './checkin-fixture.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce', launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

const evidence = process.env.PPT_CHECKIN_RESULT_SCREENSHOTS
const title = '數學習作 p.12'
const otherTitle = '閱讀習作 第三課'
const footer = '.ppt-checkin-result'
const resultButtons = 'button:not([disabled])'
const dimensions = [[1180, 820], [1440, 900], [390, 844]]
const button = (root, name) => root.getByRole('button', { name, exact: true })
const task = (page, label) => page.locator('.ppt-today-card').filter({ hasText: label })
const detail = page => page.getByRole('dialog', { name: '點收明細', exact: true })
const confirm = page => page.getByRole('alertdialog', { name: '復原這次點收？', exact: true })
const result = page => page.locator(footer)
const expand = page => result(page).getByRole('button', { name: /^展開逐筆/ })
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const last = page => page.getByRole('menuitem', { name: '上次點收結果', exact: true })

async function openWork(page, size = dimensions[0], titles = [title, otherTitle]) {
  await page.setViewportSize({ width: size[0], height: size[1] })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.checkinResult))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await returnToWork(page)
  return page.evaluate(async titles => {
    const { tasks } = await window.__pptTest.workPage.seedTodayTasks(titles.map(title => ({ title })))
    return tasks.map(row => row.key.task_id)
  }, titles)
}

async function returnToWork(page) {
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

async function show(page, taskId, patch = {}) {
  await page.evaluate(options => window.__pptTest.checkinResult.show(options), { taskId, title, ...patch })
  await expect(result(page)).toBeVisible()
}

async function finishNormally(page) {
  const body = task(page, title).locator('.ppt-today-card__body')
  await body.click()
  await expect(page.getByRole('heading', { name: `點收：${title}` })).toBeFocused()
  await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
  await expectCheckinReturn(page, body)
  await body.click()
  await expect(result(page)).toBeVisible()
}

async function openDetails(page) {
  await expand(page).click()
  await expect(detail(page).getByRole('table')).toBeVisible()
}

async function jumpToPlaza(page) {
  const plaza = page.locator('.ppt-work-col--plaza')
  if (await plaza.evaluate(node => getComputedStyle(node.parentElement).flexDirection === 'column')) {
    await plaza.evaluate(node => node.scrollIntoView())
  }
}

async function snapshot(page, width, label) {
  if (!evidence) return
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: join(evidence, `${width}-${label}.png`), animations: 'disabled' })
}

async function fullDetail(page, width, label) {
  if (!evidence) return
  const node = detail(page)
  const style = await page.addStyleTag({ content: `
    .ppt-dialog-backdrop:has(.ppt-checkin-result-detail) { position: absolute; display: block; }
    .ppt-dialog--m:has(.ppt-checkin-result-detail) { margin-inline: auto; height: auto; max-height: none; }
    .ppt-dialog__body:has(.ppt-checkin-result-detail), .ppt-checkin-result-detail__scroll { display: block; overflow: visible; }
  ` })
  const previous = page.viewportSize()
  try {
    const height = Math.ceil(await node.evaluate(element => element.getBoundingClientRect().height))
    await page.setViewportSize({ width, height: Math.max(height + 40, previous.height) })
    await node.screenshot({ path: join(evidence, `${width}-${label}-視窗全部內容.png`), animations: 'disabled' })
  } finally {
    await page.setViewportSize(previous)
    await style.evaluate(node => node.remove())
  }
}

async function measure(page, selector) {
  return page.evaluate(({ selector, resultButtons }) => {
    const bar = document.querySelector(selector)
    const plaza = document.querySelector('.ppt-work-col--plaza').getBoundingClientRect()
    const panel = bar.closest('.ppt-plaza')
    const rect = bar.getBoundingClientRect()
    const inputs = [...bar.querySelectorAll(resultButtons)].map(node => {
      const { width, height } = node.getBoundingClientRect()
      return { name: node.textContent.trim(), width, height }
    })
    const visibleText = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT)
    const sizes = []
    while (visibleText.nextNode()) {
      const node = visibleText.currentNode
      if (node.textContent.trim()) sizes.push(Number.parseFloat(getComputedStyle(node.parentElement).fontSize))
    }
    return {
      viewport: [innerWidth, innerHeight],
      shellWidth: document.querySelector('.ppt-shell').getBoundingClientRect().width,
      clientWidth: document.documentElement.clientWidth,
      height: rect.height, width: rect.width, left: rect.left,
      bottom: innerHeight - rect.bottom,
      panelBottomGap: panel && panel.getBoundingClientRect().bottom - rect.bottom,
      withinViewport: rect.top >= 0 && rect.bottom <= innerHeight,
      plazaWidth: plaza.width, plazaLeft: plaza.left,
      columnDirection: getComputedStyle(document.querySelector('.ppt-work-page')).flexDirection,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      paddingBottom: getComputedStyle(bar).paddingBottom,
      hidden: getComputedStyle(bar).visibility === 'hidden',
      minText: Math.min(...sizes), inputs,
    }
  }, { selector, resultButtons })
}

async function measureResult(page) {
  await expect.poll(async () => {
    const { width, left, plazaWidth, plazaLeft } = await measure(page, footer)
    return Math.max(Math.abs(plazaWidth - width), Math.abs(plazaLeft - left))
  }).toBeLessThan(0.05)
  const measured = await measure(page, footer)
  if (measured.columnDirection === 'row') {
    measured.undersized = await result(page).locator(resultButtons).evaluateAll(undersizedControls)
  }
  return measured
}

function expectGeometry(value, width) {
  expect(value.overflow).toBe(0)
  expect(value.width).toBeCloseTo(value.plazaWidth, 1)
  expect(value.left).toBeCloseTo(value.plazaLeft, 1)
  if (value.columnDirection === 'row') {
    expect(value.panelBottomGap).not.toBeNull()
    expect(Math.abs(value.panelBottomGap)).toBeLessThanOrEqual(0.5)
    expect(value.withinViewport).toBe(true)
  } else {
    expect(value.columnDirection).toBe('column')
    expect(value.bottom).toBe(0)
  }
  expect(value.minText).toBeGreaterThanOrEqual(12)
  if (value.columnDirection === 'row') {
    expect(value.undersized).toEqual([])
    for (const input of value.inputs) expect(input.height, input.name).toBe(36)
    expect(value.height).toBeLessThanOrEqual(128)
  } else {
    for (const input of value.inputs) {
      expect(Math.min(input.width, input.height), input.name).toBeGreaterThanOrEqual(44)
    }
    if (width !== 390) expect(value.height).toBeLessThanOrEqual(width === 1440 ? 72 : 120)
  }
}

async function expectCenterHit(locator) {
  const hit = await locator.evaluate(node => {
    const rect = node.getBoundingClientRect()
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return { hit: node.contains(target), target: target?.className, top: rect.top }
  })
  expect(hit, JSON.stringify(hit)).toMatchObject({ hit: true })
}

for (const method of ['scrollIntoView', 'Tab']) {
  test(`390×844 結果條開著時，${method} 帶入的訂正追蹤第 2 列可按`, async ({ page }) => {
    const [taskId] = await openWork(page, [390, 844])
    await page.evaluate(({ taskId, students }) => window.__pptTest.studentMode.writeRows(students.map(studentId => ({
      entity: 'correction', key: { correction_id: crypto.randomUUID() }, rev: 1,
      value: { round: 1, task_id: taskId, student_id: studentId, status: 'required', due_on: null, note: null },
    }))), { taskId, students: [studentIdOf(1), studentIdOf(2)] })
    await button(task(page, title), '更多').click()
    await page.getByRole('menuitemcheckbox', { name: '訂正追蹤' }).click()
    const tracking = page.locator('.ppt-correction-tracking')
    const second = tracking.getByRole('button', { name: /^02 .*要訂正$/ })
    await expect(second).toBeVisible()
    await show(page, taskId)

    if (method === 'Tab') {
      // Place the next row inside the viewport but in the space occupied by the fixed bar.
      await second.evaluate(node => {
        const rect = node.getBoundingClientRect()
        window.scrollBy(0, rect.bottom - innerHeight + 12)
      })
      await tracking.getByRole('button', { name: /^更多，01 / }).evaluate(node => node.focus({ preventScroll: true }))
      await page.keyboard.press('Tab')
      await expect(second).toBeFocused()
    } else {
      await second.evaluate(node => node.scrollIntoView({ block: 'end' }))
    }
    await expectCenterHit(second)

    const taskBody = task(page, title).locator('.ppt-today-card__body')
    await taskBody.evaluate(node => node.scrollIntoView({ block: 'end' }))
    await expectCenterHit(taskBody)

    const lastRow = page.getByRole('button', { name: /^轉出與封存/ })
    await lastRow.evaluate(node => node.scrollIntoView({ block: 'end' }))
    await expectCenterHit(lastRow)
  })
}

test('結果條開著與關掉後都顯示新增村民，進入點收編輯時隱藏', async ({ page }) => {
  const [taskId] = await openWork(page)
  const add = button(page, '新增村民')
  await show(page, taskId)
  await expect(page.locator('.ppt-plaza__result-task')).toContainText(title)
  await expect(add).toBeVisible()
  await expect(add).toBeEnabled()
  await button(result(page), '關掉').click()
  await expect(result(page)).toHaveCount(0)
  await expect(add).toBeVisible()
  await expect(add).toBeEnabled()
  await task(page, otherTitle).locator('.ppt-today-card__body').click()
  await expect(page.getByRole('heading', { name: `點收：${otherTitle}` })).toBeFocused()
  await expect(add).toHaveCount(0)
})

test('結果條開著時封存班仍顯示停用的新增村民與原因', async ({ page }) => {
  const [taskId] = await openWork(page)
  await page.evaluate(scope => window.__pptTest.studentMode.setClassState(
    { classSummary: { status: 'archived' }, classSummaryRev: 8 }, scope,
  ), DEMO_SCOPE)
  await show(page, taskId)
  const area = page.locator('.ppt-plaza-unassigned')
  const add = button(area, '新增村民')
  await expect(add).toBeVisible()
  await expect(add).toBeDisabled()
  await expect(area.getByRole('status')).toHaveText('這個班已封存，不能再記')
})

test('正式本機紀錄隨點收完成保存，重載維持顯示與收起，僅最近作業可由更多重開', async ({ page, context }) => {
  await openWork(page)
  await context.setOffline(true)
  await finishNormally(page)
  await expect(result(page)).toContainText('25 筆待送')
  const original = (await inspect(page)).queue.map(operation => operation.op_id)
  expect(original).toHaveLength(25)
  await openDetails(page)
  await expect(detail(page).locator('tbody tr')).toHaveCount(25)
  await expect(detail(page).getByRole('status')).toContainText('待送 25')
  await context.setOffline(false)

  async function reload() {
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
    await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), DEMO_SCOPE)
    await returnToWork(page)
  }
  await reload()
  await expect(result(page)).toBeVisible()
  await expect(detail(page)).toHaveCount(0)
  await button(result(page), '關掉').click()
  await expect(result(page)).toHaveCount(0)
  await expect(button(task(page, title), '更多')).toBeFocused()
  await reload()
  await expect(result(page)).toHaveCount(0)

  const other = button(task(page, otherTitle), '更多')
  await other.click()
  await expect(last(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  const more = button(task(page, title), '更多')
  await more.press('Enter')
  await page.keyboard.press('End')
  await expect(last(page)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(last(page)).toHaveCount(0)
  await expect(result(page)).toBeVisible()
  await expect(more).toBeFocused()
  await expect(detail(page)).toHaveCount(0)

  await task(page, otherTitle).locator('.ppt-today-card__body').click()
  await expect(result(page)).toHaveCount(0)
  await button(page, '離開').click()
  await expect(result(page)).toHaveCount(0)
  await reload()
  await expect(result(page)).toHaveCount(0)
  expect((await inspect(page)).queue.map(operation => operation.op_id)).toEqual(original)
})

for (const size of dimensions) {
  const width = size[0]
  test(`${width} 寬結果、明細、小框、失敗、復原結果、分流與未建成`, async ({ page }) => {
    const [taskId] = await openWork(page, size)
    const operationsBefore = await inspect(page)
    const writes = []
    page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/ops')) writes.push(request.url()) })

    await task(page, title).locator('.ppt-today-card__body').click()
    await expect(page.locator('.ppt-checkin-footer')).toBeVisible()
    const completion = await measure(page, '.ppt-checkin-footer')
    await button(page, '離開').click()
    await show(page, taskId, { failOnce: true })
    const cards = page.locator('.ppt-plaza-card')
    await expect(cards).toHaveCount(25)
    await jumpToPlaza(page)
    await expect(result(page).locator('.ppt-checkin-receipt__counts')).toHaveText(['21 筆已成立3 筆待送1 筆沒送成'])
    await expect(expand(page)).toHaveAccessibleName('展開逐筆')
    const initial = await measureResult(page)
    expectGeometry(initial, width)
    await snapshot(page, width, '結果列')
    const lastCardBottom = await cards.last().evaluate((node, inPanel) => {
      const scroller = inPanel ? node.closest('.ppt-plaza__scroll') : document.scrollingElement
      const previous = scroller.scrollTop
      scroller.scrollTop = scroller.scrollHeight
      const clearance = document.querySelector('.ppt-checkin-result').getBoundingClientRect().top - node.getBoundingClientRect().bottom
      scroller.scrollTop = previous
      return clearance
    }, width >= 1180)
    expect(lastCardBottom).toBeGreaterThanOrEqual(0)

    const more = button(task(page, title), '更多')
    await more.click()
    await expect(last(page)).toBeVisible()
    await snapshot(page, width, '更多上次點收結果')
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()
    await jumpToPlaza(page)

    // 從結果列直接開小框；取消只還焦點，保留相同的逐筆數字。
    const direct = button(result(page), '復原這次點收')
    await direct.press('Enter')
    await expect(confirm(page)).toBeVisible()
    await expect(detail(page)).toHaveCount(0)
    await expect(confirm(page)).toContainText('已成立的 21 筆各送一筆復原。')
    await button(confirm(page), '取消').click()
    await expect(direct).toBeFocused()

    await openDetails(page)
    if (width === 390) expect((await measure(page, footer)).hidden).toBe(true)
    await expect(detail(page).getByRole('columnheader')).toHaveText(['學生', '記成什麼', '狀態', '這一筆的加扣分'])
    await expect(detail(page).locator('tbody tr')).toHaveCount(25)
    await expect(detail(page).locator('tbody tr').first()).toContainText('樣本21')
    await expect(detail(page).getByRole('status')).toContainText('已成立 21、待送 3、1 筆沒送成')
    const a11y = await detail(page).ariaSnapshot()
    const scroll = detail(page).locator('.ppt-checkin-result-detail__scroll')
    const position = () => detail(page).getByRole('status').evaluate(node => node.getBoundingClientRect().top)
    const summaryTop = await position()
    const scrolled = await scroll.evaluate(element => {
      element.scrollTop = element.scrollHeight
      const offset = element.scrollTop
      element.scrollTop = 0
      return offset
    })
    expect(scrolled).toBeGreaterThan(0)
    expect(await position()).toBe(summaryTop)
    await snapshot(page, width, '點收明細')
    await fullDetail(page, width, '點收明細')

    const nested = button(detail(page), '復原這次點收')
    await nested.click()
    await expect(confirm(page)).toBeVisible()
    await expect(confirm(page)).toContainText('還沒送出的 3 筆放棄。')
    await expect(confirm(page)).toContainText('1 筆沒有成立，不用復原。')
    await expect(page.locator('.ppt-dialog-backdrop').first()).toHaveAttribute('inert', '')
    await snapshot(page, width, '復原確認')
    await button(confirm(page), '確認復原').click()
    const failed = page.getByRole('alertdialog', { name: '沒有存進這台裝置', exact: true })
    await expect(failed).toContainText('一筆都沒有復原')
    await expect(result(page).locator('.ppt-checkin-receipt__counts')).toContainText('21 筆已成立')
    await snapshot(page, width, '復原存不進裝置')
    await button(failed, '再試一次').click()
    await expect(failed).toHaveCount(0)
    await expect(detail(page).getByRole('status')).toContainText('已復原 17、已放棄沒送出 1、待送 4、需要處理 1、1 筆沒送成')
    await expect(button(detail(page), '去改在學')).toBeDisabled()
    await expect(detail(page).locator('tbody tr')).toHaveCount(25)
    await expect(detail(page).getByText('這一筆其實已經送到並成立', { exact: true })).toBeVisible()
    await snapshot(page, width, '復原後明細')
    await fullDetail(page, width, '復原後明細')

    const blocked = button(detail(page), '怎麼處理')
    await blocked.press('Enter')
    const split = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
    await expect(split).toContainText('樣本09')
    await expect(split).toContainText('補交，另一台裝置已修改')
    await split.press('Shift+Tab')
    await expect(button(split, '關掉')).toBeFocused()
    await snapshot(page, width, '撤不了分流')
    await split.press('Escape')
    await expect(blocked).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(expand(page)).toBeFocused()
    await snapshot(page, width, '復原結果列')
    const restored = await measureResult(page)
    expectGeometry(restored, width)
    expect(restored.height).toBe(initial.height)

    await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
    await show(page, taskId, { notCreated: true, count: 10 })
    await snapshot(page, width, '未建成結果列')
    await openDetails(page)
    await snapshot(page, width, '未建成明細')
    await button(detail(page), '復原這次點收').click()
    await expect(confirm(page)).toContainText('已成立的 0 筆各送一筆復原。')
    await expect(confirm(page)).toContainText('還沒送出的 9 筆放棄。')
    await expect(button(confirm(page), '確認復原')).toBeEnabled()
    await snapshot(page, width, '未建成僅可放棄')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await show(page, taskId, { notCreated: true, noPending: true, count: 10 })
    await button(result(page), '復原這次點收').click()
    await expect(confirm(page)).toContainText('還沒送出的 0 筆放棄。')
    await expect(button(confirm(page), '確認復原')).toBeDisabled()
    await snapshot(page, width, '未建成零待送')
    await page.keyboard.press('Escape')

    await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: false }))
    await show(page, taskId, { title: '極長作業名稱樣本｜請於閱讀完指定章節後完成三份習作並逐題檢查內容再繳交', pointValue: 100000 })
    const longTitle = await measureResult(page)
    expectGeometry(longTitle, width)
    await snapshot(page, width, '長作業名')
    if (evidence) {
      await writeFile(join(evidence, `${width}-尺寸.json`), JSON.stringify({ completion, initial, restored, longTitle, lastCardBottom, listScroll: scrolled, summaryTop }, null, 2))
      await writeFile(join(evidence, `${width}-可及性樹.yml`), a11y)
    }
    expect(writes).toEqual([])
    expect((await inspect(page)).queue).toEqual(operationsBefore.queue)
    expect((await inspect(page)).attention).toEqual(operationsBefore.attention)
  })
}

test('1180、1440、1920 寬逐張驗證點收中與結果卡的姓名完整且不被遮住', async ({ page }) => {
  const [taskId] = await openWork(page)
  await page.evaluate(() => window.__pptTest.plaza.updateStudent(25, { name: '歐陽文華' }))
  await task(page, title).locator('.ppt-today-card__body').click()
  const activeCards = page.locator('.ppt-checkin-card[data-checkin-student]')
  const resultCards = page.locator('.ppt-plaza-card--result')

  async function checkNames(cards, nameSelector, state, width) {
    await expect(cards).toHaveCount(25)
    const metrics = await cards.evaluateAll((nodes, selector) => nodes.map(card => {
      const name = card.querySelector(selector)
      const box = name.getBoundingClientRect()
      const boundary = card.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(name)
      const lines = new Set([...range.getClientRects()].map(rect => rect.top))
      const overlaps = element => {
        if (!element) return false
        const other = element.getBoundingClientRect()
        return box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top
      }
      return {
        name: name.textContent, scrollWidth: name.scrollWidth, clientWidth: name.clientWidth,
        lines: lines.size, withinCard: box.top >= boundary.top && box.bottom <= boundary.bottom,
        avatarOverlap: overlaps(card.querySelector('.ppt-avatar')),
        passportOverlap: overlaps(card.querySelector('.ppt-checkin-card__passport')),
      }
    }), nameSelector)
    expect(metrics.map(metric => metric.name)).toContain('歐陽文華')
    for (const metric of metrics) {
      const label = `${width} ${state} ${metric.name}`
      expect(metric.scrollWidth, label).toBeLessThanOrEqual(metric.clientWidth)
      expect(metric.lines, label).toBeLessThanOrEqual(2)
      expect(metric.withinCard, label).toBe(true)
      expect(metric.avatarOverlap, label).toBe(false)
      expect(metric.passportOverlap, label).toBe(false)
    }
  }

  const sizes = [[1180, 820], [1440, 900], [1920, 1080]]
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await checkNames(activeCards, '.ppt-checkin-card__name', '點收中', width)
  }
  await button(page, '離開').click()
  await show(page, taskId, { failOnce: true })
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await checkNames(resultCards, '.ppt-plaza-card__name', '結果', width)
  }
})

test('820、1023、1024、1025 依工作欄斷點讓位，轉寬與閉窗後維持結果', async ({ page }) => {
  const [taskId] = await openWork(page)
  await show(page, taskId)
  const evidenceRows = []
  async function captureBoundary(width, label) {
    await page.setViewportSize({ width, height: width === 820 ? 1180 : 768 })
    await jumpToPlaza(page)
    const measured = await measureResult(page)
    expectGeometry(measured, width)
    const narrow = measured.shellWidth < 1024
    expect(measured.columnDirection).toBe(narrow ? 'column' : 'row')
    await openDetails(page)
    const covered = await measure(page, footer)
    expect(covered.hidden).toBe(narrow)
    await snapshot(page, label, '斷點明細')
    await page.keyboard.press('Escape')
    await expect(expand(page)).toBeFocused()
    await snapshot(page, label, '斷點結果列')
    evidenceRows.push({ label, measured, covered })
    return measured
  }
  for (const width of [820, 1023, 1024, 1025]) {
    await captureBoundary(width, width)
  }
  for (const width of [1023, 1024, 1025]) {
    const existing = evidenceRows.find(row => row.measured.shellWidth === width)
    if (existing) continue
    const previous = evidenceRows.find(row => row.label === width).measured
    const adjusted = width + (width - previous.shellWidth)
    const measured = await captureBoundary(adjusted, `容器${width}`)
    expect(measured.shellWidth).toBe(width)
  }
  if (evidence) await writeFile(join(evidence, '斷點尺寸.json'), JSON.stringify(evidenceRows, null, 2))
})

test('兩個復原入口先聚焦取消，Enter 和 Esc 零操作並還焦，重開讀取最新筆數', async ({ page }) => {
  const [taskId] = await openWork(page)
  const before = await inspect(page)
  await show(page, taskId)
  const direct = button(result(page), '復原這次點收')
  for (const key of ['Enter', 'Escape']) {
    await direct.click()
    await expect(button(confirm(page), '取消')).toBeFocused()
    await expect(confirm(page)).toContainText('3 筆放棄')
    await page.keyboard.press(key)
    await expect(confirm(page)).toHaveCount(0)
    await expect(direct).toBeFocused()
  }
  await openDetails(page)
  const nested = button(detail(page), '復原這次點收')
  for (const key of ['Enter', 'Escape']) {
    await nested.click()
    await expect(button(confirm(page), '取消')).toBeFocused()
    if (key === 'Enter') {
      await expect(confirm(page)).toContainText('3 筆放棄')
      await show(page, taskId, { noPending: true })
    }
    await expect(confirm(page)).toContainText('0 筆放棄')
    await expect(confirm(page)).toContainText('24 筆各送一筆復原')
    await expect(confirm(page)).toContainText('1 筆沒有成立')
    await page.keyboard.press(key)
    await expect(confirm(page)).toHaveCount(0)
    await expect(nested).toBeFocused()
  }
  expect((await inspect(page)).queue).toEqual(before.queue)
  await expect(detail(page).getByRole('status')).toContainText('已成立 24')
})

test('關掉後作業卡重開同一輪，重載、換日、換班與切任務不混用結果', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-28T04:00:00Z'))
  await openWork(page)
  await context.setOffline(true)
  await finishNormally(page)
  const initial = (await inspect(page)).queue
  const drafts = () => page.evaluate(() => window.__pptTest.checkin.drafts())
  const body = task(page, title).locator('.ppt-today-card__body')
  const other = task(page, otherTitle).locator('.ppt-today-card__body')
  async function close() {
    await button(result(page), '關掉').click()
    await expect(result(page)).toHaveCount(0)
  }
  async function reopen() {
    await expect(body).toContainText('已點收')
    await body.click()
    await expect(button(result(page), '復原這次點收')).toBeVisible()
    await expect(page.locator('.ppt-checkin')).toHaveCount(0)
    expect((await inspect(page)).queue).toEqual(initial)
  }
  await close()
  await reopen()
  expect(await drafts()).toEqual([])
  await close()
  await context.setOffline(false)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), DEMO_SCOPE)
  await returnToWork(page)
  await expect(result(page)).toHaveCount(0)
  await context.setOffline(true)
  await reopen()
  const calendar = page.locator('.ppt-journal__title button')
  await calendar.click()
  await page.locator('[data-date="2026-11-27"]').click()
  await expect(result(page)).toHaveCount(0)
  await expect(body).toHaveCount(0)
  await page.locator('[data-date="2026-11-28"]').click()
  await calendar.click()
  await expect(calendar).toBeFocused()
  await reopen()
  await close()
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), { ...DEMO_SCOPE, classId: 'other-scope' })
  await expect(result(page)).toHaveCount(0)
  await expect(body).toHaveCount(0)
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await returnToWork(page)
  await expect(result(page)).toHaveCount(0)
  await reopen()
  await other.click()
  await expect(result(page)).toHaveCount(0)
  const otherDrafts = await drafts()
  expect(otherDrafts).toHaveLength(1)
  await reopen()
  expect(await drafts()).toEqual(otherDrafts)
  await other.click()
  await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
  await expectCheckinReturn(page, other)
  await other.click()
  await expect(result(page)).toContainText(otherTitle)
  await close()
  const beforeReopen = await inspect(page)
  const savedDrafts = await drafts()
  await expect(body.locator('[data-checked-in="true"]')).toHaveText('已點收')
  await body.click()
  await expect(result(page)).toContainText(title)
  await openDetails(page)
  await expect(detail(page)).toContainText(title)
  expect(new Set(await detail(page).locator('tbody tr').evaluateAll(rows =>
    rows.map(row => row.dataset.checkinResultOp)))).toEqual(new Set(initial.map(op => op.op_id)))
  await page.keyboard.press('Escape')
  expect(await drafts()).toEqual(savedDrafts)
  expect((await inspect(page)).queue).toEqual(beforeReopen.queue)
  await other.click()
  await expect(result(page)).toHaveCount(1)
  await expect(result(page)).toContainText(otherTitle)
  await close()
  const beforeMidnight = (await inspect(page)).queue.map(op => op.op_id)
  await context.setOffline(false)
  await page.clock.setFixedTime(new Date('2026-11-29T04:00:00Z'))
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), DEMO_SCOPE)
  await returnToWork(page)
  await context.setOffline(true)
  await calendar.click()
  await page.locator('[data-date="2026-11-28"]').click()
  await calendar.click()
  await expect(other.locator('[data-checked-in="true"]')).toHaveText('已點收')
  await expect(result(page)).toHaveCount(0)
  await button(task(page, otherTitle), '更多').click()
  await last(page).click()
  await expect(button(result(page), '復原這次點收')).toBeVisible()
  expect((await inspect(page)).queue.map(op => op.op_id)).toEqual(beforeMidnight)
})

test('結果列用成立與待送計數，拒絕由逐筆入口提示', async ({ page }) => {
  const [taskId] = await openWork(page)
  await show(page, taskId, { count: 23 })
  const status = result(page).getByRole('status')
  await expect(status).toContainText('19 筆已成立')
  await expect(status).toContainText('3 筆待送')
  await expect(status).not.toContainText(/準時|扣分|需要處理/)
  await button(result(page), '展開逐筆').click()
  await expect(detail(page).getByText('資料已更新', { exact: true })).toBeVisible()
  await expect(button(detail(page), '去待確認')).toHaveCount(0)
})

function rawDraft(page, taskId, state, choice) {
  return page.evaluate(async ({ taskId, scope, state, choice }) => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('ppt-revamp')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('checkInDrafts', state === 'save' ? 'readwrite' : 'readonly')
        const store = tx.objectStore('checkInDrafts')
        const key = [scope.accountId, scope.classId, JSON.stringify(['teacher-checkin', taskId])]
        const read = store.get(key)
        read.onsuccess = () => {
          if (state === 'read') window.newerCheckinDraft = read.result
          else {
            const next = window.newerCheckinDraft
            next.draft.generation = crypto.randomUUID()
            if (choice) next.draft.choice = choice
            else next.draft.versions.clear()
            store.put(next)
          }
        }
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }, { scope: DEMO_SCOPE, taskId, state, choice })
}

test('較新草稿優先，捨棄後作業卡回到同一輪結果', async ({ page, context }) => {
  const [taskId] = await openWork(page)
  await context.setOffline(true)
  const body = task(page, title).locator('.ppt-today-card__body')
  await body.click()
  await expect(page.locator('.ppt-checkin')).toBeVisible()
  await button(page.locator('.ppt-checkin-head'), '離開').click()
  await rawDraft(page, taskId, 'read')
  await finishNormally(page)
  const before = (await inspect(page)).queue
  await button(result(page), '關掉').click()
  await expect(result(page)).toHaveCount(0)
  await rawDraft(page, taskId, 'save', 'late')
  await page.evaluate(() => window.__pptTest.studentMode.writeRows([]))
  await expect(body).toContainText('點收到一半')
  await body.click()
  await expect(page.locator('.ppt-checkin')).toBeVisible()
  await expect(button(page.locator('.ppt-checkin-footer'), '遲交')).toHaveAttribute('aria-pressed', 'true')
  await button(task(page, title), '更多').click()
  await page.getByRole('menuitem', { name: '捨棄草稿' }).click()
  await expect(page.locator('.ppt-checkin')).toHaveCount(0)
  await expect(body).toContainText('已點收')
  await body.click()
  await expect(result(page)).toBeVisible()
  expect((await inspect(page)).queue).toEqual(before)
})

for (const exit of ['離開', '完成點收']) {
  test(`隔天在空草稿按「${exit}」回廣場，空草稿不會擋住原輪`, async ({ page, context }) => {
    await page.clock.setFixedTime(new Date('2026-11-28T04:00:00Z'))
    const [taskId] = await openWork(page, dimensions[0], ['測試作業1', '測試作業2'])
    const name = '測試作業1'
    const body = task(page, name).locator('.ppt-today-card__body')
    await context.setOffline(true)
    await body.click()
    await expect(page.getByRole('heading', { name: `點收：${name}` })).toBeFocused()
    await rawDraft(page, taskId, 'read')
    await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
    await expectCheckinReturn(page, body)
    await body.click()
    await expect(result(page)).toContainText(name)
    await button(result(page), '關掉').click()
    await page.clock.setFixedTime(new Date('2026-11-29T04:00:00Z'))
    await rawDraft(page, taskId, 'save')
    await page.evaluate(() => window.__pptTest.studentMode.writeRows([]))
    const calendar = page.locator('.ppt-journal__title button')
    await calendar.click()
    await page.locator('[data-date="2026-11-28"]').click()
    await calendar.click()
    await body.click()
    await expect(page.locator('.ppt-checkin')).toBeVisible()
    const before = (await inspect(page)).queue
    const handoffs = await page.evaluate(() => window.__pptTest.checkin.handoffs())
    await button(page.locator(exit === '離開' ? '.ppt-checkin-head' : '.ppt-checkin-footer'), exit).click()
    await expect(page.locator('.ppt-checkin')).toHaveCount(0)
    await expect(page.locator('.ppt-plaza')).toBeVisible()
    await expect(result(page)).toHaveCount(0)
    expect(await page.evaluate(() => window.__pptTest.checkin.drafts())).toEqual([])
    expect((await inspect(page)).queue).toEqual(before)
    expect(await page.evaluate(() => window.__pptTest.checkin.handoffs())).toEqual(handoffs)
    await page.clock.setFixedTime(new Date('2026-11-28T04:00:00Z'))
    await context.setOffline(false)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
    await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), DEMO_SCOPE)
    await returnToWork(page)
    await expect(body).toContainText('已點收')
    await body.click()
    await expect(result(page)).toContainText(name)
  })
}

test('隔天從日誌選回檢視日，主卡直接重開原輪且不寫草稿或操作', async ({ page, context }) => {
  const name = '測試作業1'
  await page.clock.setFixedTime(new Date('2026-11-28T04:00:00Z'))
  await openWork(page, dimensions[0], [name, '測試作業2'])
  await context.setOffline(true)
  const body = task(page, name).locator('.ppt-today-card__body')
  await body.click()
  await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
  const readHandoffs = () => page.evaluate(() => window.__pptTest.checkin.handoffs())
  await expect.poll(readHandoffs).toHaveLength(1)
  const handoffs = await readHandoffs()
  const before = (await inspect(page)).queue
  await page.clock.setFixedTime(new Date('2026-11-29T04:00:00Z'))
  const calendar = page.locator('.ppt-journal__title button')
  await calendar.click()
  await page.locator('[data-date="2026-11-28"]').click()
  await calendar.click()
  await expect(body.locator('[data-checked-in="true"]')).toHaveText('已點收')
  await body.click()
  await expect(result(page)).toContainText(name)
  await expect(page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', handoffs[0].operationIds[0])
  await expect(page.locator('.ppt-checkin')).toHaveCount(0)
  expect(await page.evaluate(() => window.__pptTest.checkin.drafts())).toEqual([])
  expect(await readHandoffs()).toEqual(handoffs)
  expect((await inspect(page)).queue).toEqual(before)
})
