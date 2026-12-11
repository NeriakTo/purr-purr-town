import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const today = '2026-11-15'
const clock = new Date(`${today}T09:00:00+08:00`)
const other = { ...DEMO_SCOPE, classId: 'test-class-other' }
const screenshots = process.env.PPT_STUDENT_MODE_SCREENSHOTS
const referenceMeasure = process.env.PPT_STUDENT_MODE_REFERENCE_MEASURE
const setup = (page, name, ...args) => page.evaluate(([method, params]) => window.__pptTest.studentMode[method](...params), [name, args])
const demo = (page, name, ...args) => page.evaluate(([method, params]) => window.__pptTest.demoClass[method](...params), [name, args])
const inject = (page, inputs) => page.evaluate(value => window.__pptTest.shell.setSyncInputs(value), inputs)
const seed = (page, tasks) => page.evaluate(values => window.__pptTest.workPage.seedTodayTasks(values), tasks)
const queue = async page => (await setup(page, 'inspect')).queue
const screen = page => page.locator('.ppt-student-mode')
const card = (page, seat) => screen(page).locator(`[data-seat="${seat}"]`)
const send = page => screen(page).locator('.ppt-student-mode__send')
const status = page => screen(page).getByRole('status')
const choose = (page, name) => screen(page).getByRole('radio', { name, exact: true })
const taskTitle = '數學習作 p.12'
const forbidden = ['私人測試評語', '私人測試觀察', '私人測試公告', '私人測試商品', '私人測試設定',
  '98765', '私人測試背包', '私人測試交易', '私人測試歷史']

test.use({
  timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 },
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
})

async function prepare(page, { runningClock = false } = {}) {
  const requests = []
  page.on('request', request => {
    if (request.method() !== 'GET') requests.push(new URL(request.url()).pathname)
  })
  if (runningClock) await page.clock.install({ time: clock })
  else await page.clock.setFixedTime(clock)
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await demo(page, 'enter')
  return requests
}

async function open(page) {
  await setup(page, 'enter')
  await expect(screen(page).getByRole('heading', { name: '學生點收' })).toBeVisible()
}

async function record(page, seat, label) {
  await choose(page, label).check()
  await card(page, seat).click()
  await expect(card(page, seat)).toContainText(label === '收回' ? '待收，待送' : label + '，待送')
}

function confirmStatus(page, taskId, seat, status) {
  return setup(page, 'writeRows', [{
    entity: 'submission', key: { task_id: taskId, student_id: studentIdOf(seat) },
    rev: 2, value: { assignment_active: true, status },
  }])
}

async function shot(page, width, label) {
  if (screenshots) await page.screenshot({ path: join(screenshots, `${width}-${label}.png`), animations: 'disabled' })
}

async function cut(locator, width, label) {
  if (screenshots) await locator.screenshot({ path: join(screenshots, `${width}-${label}.png`), animations: 'disabled' })
}

test('班級、作業、小隊與退出只讀取核准欄位，空佇列和有待送各驗一次', async ({ page }) => {
  const requests = await prepare(page)
  const { tasks } = await seed(page, [
    { title: '同名作業', counts: { on_time: 1 } },
    { title: '同名作業', counts: { late: 1 } },
    { title: '今日另一份' },
    { title: '已作廢作業', voided: true },
    { title: '昨日作業', dueOn: '2026-11-14' },
    { title: '明日作業', dueOn: '2026-11-16' },
  ])
  const sensitive = [
    ['comment', { student_id: studentIdOf(1) }, { content: forbidden[0] }],
    ['observation', { student_id: studentIdOf(1) }, { text: forbidden[1] }],
    ['announcement', { announcement_id: '測試公告' }, { text: forbidden[2] }],
    ['product', { product_id: '測試商品' }, { name: forbidden[3] }],
    ['setting', { key: '測試設定' }, { value: forbidden[4] }],
    ['account', { student_id: studentIdOf(1) }, { balance: Number(forbidden[5]) }],
    ['inventory_item', { item_id: '測試物品' }, { name: forbidden[6] }],
  ].map(([entity, key, value]) => ({ entity, key, value, rev: 2 }))
  await setup(page, 'writeRows', sensitive)
  await setup(page, 'writeStream', 'transactions', [{ transaction_id: '測試交易', student_id: studentIdOf(1), note: forbidden[7] }])
  await setup(page, 'writeStream', 'operations', [{ op_id: '測試歷史', note: forbidden[8] }])
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await page.getByRole('button', { name: '展開月曆' }).click()
  await page.getByRole('dialog', { name: '月曆' }).locator('button[data-date="2026-11-18"]').click()
  for (const hasQueue of [false, true]) {
    if (hasQueue) {
      await setup(page, 'leave')
      await demo(page, 'createPending')
      await setup(page, 'queueStatus', DEMO_SCOPE, { task_id: tasks[0].key.task_id, student_id: studentIdOf(13), status: 'on_time' })
    }
    await open(page)
    if (hasQueue) {
      await choose(page, '今日另一份').check()
      await record(page, 14, '準時')
    }
    await expect(send(page)).toHaveText(hasQueue ? '還沒送出 1 位' : '都送出了')
    const before = await setup(page, 'inspect')
    expect(before.transactions[0].note).toBe(forbidden[7])
    expect(before.operations[0].note).toBe(forbidden[8])
    const writes = requests.length
    await expect(choose(page, '同名作業')).toHaveCount(2)
    await expect(choose(page, '今日另一份')).toBeVisible()
    await expect(screen(page).getByText(/已作廢作業|昨日作業|明日作業/)).toHaveCount(0)
    const sameNames = choose(page, '同名作業')
    await sameNames.first().check()
    const first = await card(page, 1).innerText()
    await sameNames.last().check()
    expect(await card(page, 1).innerText()).not.toBe(first)
    await choose(page, '準時').check()
    await choose(page, 'A 小隊').check()
    await expect(choose(page, '準時')).toBeChecked()
    await expect(screen(page).locator('[data-seat]')).toHaveCount(4)
    await sameNames.first().check()
    await expect(choose(page, 'A 小隊')).toBeChecked()
    await expect(choose(page, '缺交')).toBeChecked()
    await choose(page, '全班').check()
    await expect(card(page, 25)).toBeVisible()
    await expect(screen(page).getByRole('heading', { name: '沒分小隊' })).toHaveCount(1)
    const markup = await screen(page).evaluate(node => node.outerHTML)
    const ax = await screen(page).ariaSnapshot()
    for (const text of forbidden) {
      expect(markup).not.toContain(text)
      expect(ax).not.toContain(text)
    }
    expect(ax).not.toMatch(/連線與待送|鈴鐺|登出|設定|交易|背包|商店|評語|觀察紀錄|公告|小鎮地圖/)
    await expect(page.locator('.ppt-app, .ppt-header, [role="dialog"], .ppt-banners, .ppt-student-mode a')).toHaveCount(0)
    const exit = screen(page).getByRole('button', { name: '退出' })
    await exit.focus()
    await exit.press('Enter')
    expect(await setup(page, 'exitCalls')).toEqual({ count: hasQueue ? 2 : 1, hasFocus: true })
    const after = await setup(page, 'inspect')
    expect(after).toEqual(before)
    expect(requests.length - writes).toBe(0)
    if (screenshots) await writeFile(join(screenshots, '..', 'evidence', `readonly-${Number(hasQueue)}.json`),
      JSON.stringify({ before, after, extraWrites: requests.length - writes, ax }, null, 2))
  }
})

test('鍵盤焦點、原生方向鍵與保存播報，已定與未參與均不可建單', async ({ page }) => {
  await prepare(page)
  await seed(page, [{ title: taskTitle, counts: { on_time: 1, pending: 1, inactive: 1, none: 1 } }])
  await page.evaluate(() => window.__pptTest.plaza.updateStudent(3, { name: '測試02' }))
  await open(page)
  const exit = screen(page).getByRole('button', { name: '退出' })
  await expect(status(page)).toBeEmpty()
  await exit.focus()
  await page.keyboard.press('Tab')
  await expect(choose(page, taskTitle)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(choose(page, '全班')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(choose(page, 'A 小隊')).toBeChecked()
  await expect(choose(page, 'A 小隊')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(card(page, 2)).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(choose(page, 'A 小隊')).toBeFocused()
  await expect(card(page, 2)).toHaveAccessibleName('2 測試02 待收')
  const changes = await status(page).evaluate(node => {
    const observed = []
    window.studentModeAnnouncements = observed
    new MutationObserver(() => { if (node.textContent) observed.push(node.textContent) }).observe(node, { childList: true, subtree: true })
    return observed
  })
  expect(changes).toEqual([])
  await card(page, 2).press('Space')
  await expect(status(page)).toHaveText('2 測試02 缺交，待送')
  await expect(card(page, 2)).toBeFocused()
  await expect(card(page, 2)).toContainText('缺交，待送')
  for (const seat of [1, 3, 4]) {
    await expect(card(page, seat)).toBeDisabled()
    await card(page, seat).press('Enter')
    await card(page, seat).evaluate(button => button.click())
  }
  expect(await page.evaluate(() => window.studentModeAnnouncements)).toEqual(['2 測試02 缺交，待送'])
  expect(await queue(page)).toHaveLength(1)
  await choose(page, '全班').check()
  await expect(status(page)).toBeEmpty()
  await setup(page, 'leave')
  await open(page)
  await expect(status(page)).toBeEmpty()
})

test('空作業、跨午夜的立即寫入閘門及遲到的異班資料', async ({ page }) => {
  await prepare(page)
  await open(page)
  await expect(screen(page).getByText('今天沒有要收的作業')).toBeVisible()
  await expect(screen(page).getByRole('radio')).toHaveCount(0)
  await seed(page, [{ title: taskTitle }, { title: '隔日作業', dueOn: '2026-11-16' }])
  await expect(card(page, 1)).toContainText('待收')
  await page.clock.setFixedTime(new Date('2026-11-16T00:00:01+08:00'))
  await card(page, 1).press('Enter')
  expect(await queue(page)).toEqual([])
  await setup(page, 'selectClass', other)
  await expect(screen(page).getByText('測試班')).toHaveCount(0)
  await expect(screen(page).locator('[data-seat]')).toHaveCount(0)
  await expect(screen(page).getByText('今天沒有要收的作業')).toHaveCount(0)
  await setup(page, 'writeRows', [{ entity: 'class', key: { class_id: other.classId }, rev: 1, value: { name: '另一個測試班' } }], other)
  await expect(screen(page).locator('[data-seat]')).toHaveCount(0)
  await open(page)
  await expect(screen(page).getByText('另一個測試班')).toBeVisible()
  await expect(screen(page).getByText('今天沒有要收的作業')).toBeVisible()
  await setup(page, 'selectClass', DEMO_SCOPE)
  await open(page)
  await expect(choose(page, '隔日作業')).toBeChecked()
})

test('離線重點、收回依序追加，登入失效與前項暫停仍可寫入，未建成阻止寫入', async ({ page }) => {
  await prepare(page)
  const { tasks, submissions } = await seed(page, [
    { title: taskTitle }, { title: '先前作業', dueOn: '2026-11-14' },
  ])
  const [task, yesterday] = tasks
  const otherResult = await setup(page, 'queueStatus', other, {
    task_id: task.key.task_id, student_id: studentIdOf(1), status: 'late',
  })
  expect(otherResult.kind).toBe('created')
  await demo(page, 'createPending')
  await demo(page, 'pauseOnePending')
  await demo(page, 'expireLogin')
  await inject(page, { offline: true })
  await open(page)
  await expect(send(page)).toHaveText('都送出了')
  await choose(page, '收回').check()
  await expect(card(page, 1)).toBeDisabled()
  await card(page, 1).press('Enter')
  expect(await queue(page)).toHaveLength(1)
  await choose(page, '缺交').check()
  const operations = []
  for (const [label, text, intent] of [
    ['缺交', '缺交，待送', 'missing'], ['遲交', '遲交，待送', 'late'], ['收回', '待收，待送', 'pending'],
  ]) {
    await choose(page, label).check()
    await card(page, 1).click()
    await expect(card(page, 1)).toContainText(text)
    const current = (await queue(page)).slice(1)
    expect(current.slice(0, -1)).toEqual(operations)
    const item = current.at(-1)
    expect(item.type).toBe('submission.set_status')
    expect(item.payload).toEqual({ task_id: task.key.task_id, student_id: studentIdOf(1), status: intent })
    expect(item.expect).toEqual(operations.length ? { after_op: operations.at(-1).op_id } : { rev: 1 })
    operations.push(item)
  }
  expect(new Set(operations.map(op => op.op_id)).size).toBe(3)
  expect(operations.map(op => op.client_seq)).toEqual([2, 3, 4])
  await expect(send(page)).toHaveText('離線，連線後自動送出')
  await setup(page, 'queueStatus', DEMO_SCOPE, { task_id: yesterday.key.task_id, student_id: studentIdOf(2), status: 'on_time' })
  await inject(page, { offline: false })
  await expect(send(page)).toHaveText('還沒送出 1 位')
  await choose(page, '準時').check()
  await card(page, 2).click()
  await expect(send(page)).toHaveText('還沒送出 2 位')
  await setup(page, 'setClassState', { notCreated: true })
  await expect(send(page)).toHaveText('這個班暫時不能點收，請交給老師')
  await expect(card(page, 2)).toBeDisabled()
  await card(page, 2).press('Enter')
  expect(await queue(page)).toHaveLength(6)
  const saved = await setup(page, 'inspect')
  expect(saved.rows.find(row => row.entity === 'submission' && row.key.task_id === task.key.task_id &&
    row.key.student_id === studentIdOf(1))).toMatchObject(submissions[0])
  if (screenshots) await writeFile(join(screenshots, '..', 'evidence', 'offline-operations.json'), JSON.stringify(operations, null, 2))
})

test('本機交易失敗時只顯失敗提示，資料庫沒有半筆且可再點', async ({ page }) => {
  await prepare(page, { runningClock: true })
  await seed(page, [{ title: taskTitle }])
  await open(page)
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'queuedOps') this.transaction.abort()
      return original.apply(this, args)
    }
  })
  await card(page, 1).click()
  await expect(card(page, 1)).toContainText('沒送成，請告訴老師')
  await expect(status(page)).toHaveText('1 測試01 沒送成，請告訴老師')
  await expect(card(page, 1)).toBeFocused()
  expect(await queue(page)).toEqual([])
  await page.clock.fastForward(3100)
  await expect(card(page, 1)).toContainText('待收')
})

for (const [width, height] of [[820, 1180], [1180, 820]]) {
  test(`${width}×${height} 兩關版面圖與容器量測`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await prepare(page)
    await open(page)
    await expect(screen(page).getByText('今天沒有要收的作業')).toBeVisible()
    await shot(page, width, '今天沒有作業')
    const top = screen(page).locator('header')
    await cut(top, width, '頂列-都送出了')
    const { tasks } = await seed(page, [{ title: taskTitle, counts: { on_time: 1, leave: 1, inactive: 1 } }])
    const taskId = tasks[0].key.task_id
    for (const seat of [5, 15]) await confirmStatus(page, taskId, seat, seat === 5 ? 'late' : 'missing')
    await record(page, 4, '缺交')
    await record(page, 9, '遲交')
    await record(page, 9, '收回')
    await expect(send(page)).toHaveText('還沒送出 2 位')
    await expect(card(page, 9)).toContainText('待收，待送')
    await shot(page, width, '全班')
    await cut(top, width, '頂列-待送')
    for (const [seat, label] of [[1, '已定'], [3, '沒有這份作業'], [4, '缺交待送'], [5, '正式遲交'], [6, '待收'], [9, '收回待送']]) {
      await cut(card(page, seat), width, `組員卡-${label}`)
    }
    await inject(page, { offline: true })
    await expect(send(page)).toHaveText('離線，連線後自動送出')
    await cut(top, width, '頂列-離線')
    await inject(page, { offline: false })
    if (referenceMeasure) await page.addScriptTag({ path: referenceMeasure })
    const measure = () => page.evaluate(() => {
      const root = document.querySelector('.ppt-student-mode')
      const scroll = root.querySelector('.ppt-student-mode__scroll')
      const footer = root.querySelector('footer').getBoundingClientRect()
      const cardElements = [...root.querySelectorAll('[data-seat]')]
      const controls = [...root.querySelectorAll('button, input')].map(element => element.getBoundingClientRect())
      const visibleCards = cardElements.filter(element => element.getBoundingClientRect().bottom <= footer.top).length
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let characters = 0
      let text = walker.nextNode()
      while (text) {
        const range = document.createRange()
        range.selectNodeContents(text)
        if ([...range.getClientRects()].some(rect => rect.width > 1 && rect.bottom <= footer.top && rect.bottom > 0 ||
            rect.width > 1 && text.parentElement.closest('footer'))) {
          characters += [...text.textContent.replace(/\s+/gu, '')].length
        }
        text = walker.nextNode()
      }
      const minimum = (items, read) => Math.min(...items.map(read))
      const textSizes = [...root.querySelectorAll('*')].filter(node => node.getBoundingClientRect().width > 1 &&
        [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim()))
      return {
        width: scroll.clientWidth,
        columns: getComputedStyle(root.querySelector('.ppt-student-mode__grid')).gridTemplateColumns.split(' ').length,
        minCardWidth: minimum(cardElements, element => element.getBoundingClientRect().width),
        minCardHeight: minimum(cardElements, element => element.getBoundingClientRect().height),
        avatar: root.querySelector('.ppt-avatar').getBoundingClientRect().width,
        minControlWidth: minimum(controls, box => box.width), minControlHeight: minimum(controls, box => box.height),
        visibleCards, characters, cjk: window.WFM?.measureTextBudget(root).cjk,
        minFont: minimum(textSizes, element => parseFloat(getComputedStyle(element).fontSize)),
        horizontalOverflow: scroll.scrollWidth - scroll.clientWidth,
        footerBottom: footer.bottom,
      }
    })
    const assertLayout = (value, columns) => {
      expect(value).toMatchObject({ columns, minCardHeight: 148, avatar: 64, horizontalOverflow: 0, footerBottom: height })
      expect(value.minCardWidth).toBeGreaterThanOrEqual(104)
      expect(value.minControlWidth).toBeGreaterThanOrEqual(44)
      expect(value.minControlHeight).toBeGreaterThanOrEqual(44)
      expect(value.minFont).toBeGreaterThanOrEqual(12)
    }
    const normal = await measure()
    assertLayout(normal, 4)
    const scrollStyle = await page.addStyleTag({
      content: '.ppt-student-mode__scroll { overflow-y: scroll; scrollbar-gutter: stable } .ppt-student-mode__scroll::-webkit-scrollbar { width: 17px }',
    })
    const withScrollbar = await measure()
    assertLayout(withScrollbar, 4)
    expect(withScrollbar.width).toBe(width - 17)
    const edges = []
    for (const gutter of [17, 0]) {
      if (gutter === 0) await scrollStyle.evaluate(node => { node.textContent = '.ppt-student-mode__scroll { scrollbar-width: none }' })
      for (const [containerWidth, columns] of [[1023, 4], [1024, 4], [621, 4], [622, 4], [390, 3]]) {
        await screen(page).evaluate((node, size) => { node.style.width = `${size}px` }, containerWidth + gutter)
        const measured = await measure()
        expect(measured).toMatchObject({ width: containerWidth, columns, horizontalOverflow: 0 })
        expect(measured.minCardWidth).toBeGreaterThanOrEqual(104)
        edges.push({ gutter, ...measured })
      }
    }
    await scrollStyle.evaluate(node => node.remove())
    await screen(page).evaluate(node => node.style.removeProperty('width'))
    const last = card(page, 25)
    await last.scrollIntoViewIfNeeded()
    expect(await last.evaluate(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button') === node
    })).toBe(true)
    await expect(screen(page).locator('footer')).toBeVisible()
    await screen(page).locator('.ppt-student-mode__scroll').evaluate(node => { node.scrollTop = 0 })

    await seed(page, [{ title: '國語習作 第 3 課' }])
    await choose(page, taskTitle).check()
    await choose(page, 'A 小隊').check()
    await expect(screen(page).locator('[data-seat]')).toHaveCount(4)
    await shot(page, width, '看單一小隊')
    await choose(page, '全班').check()
    await demo(page, 'expireLogin')
    await expect(send(page)).toHaveText('還沒送出 2 位')
    await cut(top, width, '頂列-登入失效待送')
    await shot(page, width, '登入失效')
    await setup(page, 'setClassState', { notCreated: true })
    await expect(send(page)).toHaveText('這個班暫時不能點收，請交給老師')
    await shot(page, width, '沒有建成')
    if (screenshots) await writeFile(join(screenshots, '..', 'evidence', `layout-${width}.json`),
      JSON.stringify({ normal, withScrollbar, edges }, null, 2))
  })
}

test('窄容器、長姓名與班名會換行，頭像高像素與缺圖保留位置', async ({ page }) => {
  await prepare(page)
  const longTask = '很長的測試作業名稱'.repeat(16)
  await seed(page, [{ title: longTask }, { title: taskTitle }])
  await setup(page, 'writeRows', [
    { ...DEMO_ROWS[0], rev: 2, value: { ...DEMO_ROWS[0].value, name: '很長的測試班名稱'.repeat(12) } },
    { ...DEMO_ROWS.find(row => row.entity === 'student'), rev: 2, value: {
      name: '很長的測試學生姓名'.repeat(5), seat_number: 1, avatar: 'v2:cat', group_key: 'A', enrollment_status: 'enrolled',
    } },
  ])
  let blockedAvatarRequests = 0
  await page.route(url => /\/cat-\d+(?:-[\w-]+)?\.webp$/.test(url.pathname), route => {
    blockedAvatarRequests += 1
    return route.abort()
  })
  await open(page)
  await screen(page).evaluate(node => { node.style.width = '390px' })
  await expect(choose(page, longTask)).toBeVisible()
  expect((await choose(page, longTask).boundingBox()).height).toBeGreaterThan(44)
  await expect(card(page, 1).getByText(/很長的測試學生姓名/)).toBeVisible()
  expect(await card(page, 1).evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(112)
  expect(await screen(page).evaluate(node => node.scrollWidth)).toBe(390)
  const tiny = card(page, 2).locator('picture')
  await expect(tiny.locator('source')).toHaveAttribute('srcset', /80/)
  await expect(tiny.locator('img')).toHaveAttribute('alt', '')
  await expect(card(page, 1).locator('img')).toHaveCount(0)
  await expect(card(page, 1).locator('.ppt-avatar')).toBeVisible()
  expect(blockedAvatarRequests).toBeGreaterThan(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await card(page, 1).evaluate(node => getComputedStyle(node).animationName)).toBe('none')
})

test('高像素密度實際載入兩倍頭像，顯示尺寸維持五十六', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, deviceScaleFactor: 2, timezoneId: 'Asia/Taipei' })
  try {
    await prepare(page)
    await seed(page, [{ title: taskTitle }])
    await open(page)
    const image = card(page, 1).locator('img')
    await expect.poll(() => image.evaluate(node => ({ url: node.currentSrc, natural: node.naturalWidth })))
      .toMatchObject({ url: /-80-[^/]+\.webp$/, natural: 80 })
    expect((await image.boundingBox()).width).toBe(56)
  } finally {
    await page.close()
  }
})

function localOrigin() {
  const origin = process.env.PPT_BACKEND_ORIGIN
  test.skip(!origin, '需要本機受控收據')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  return origin
}

async function interceptBackend(context, origin) {
  const rows = new Map()
  const accepted = new Map()
  const received = []
  const rejects = new Map()
  const serverTime = clock.toISOString()
  let sequence = 1
  let sending
  let reading
  let loseOnce = false
  const rowKey = row => JSON.stringify([row.entity, row.key])
  const put = values => { for (const row of values) rows.set(rowKey(row), row) }
  put(DEMO_ROWS)

  function receipt(operation) {
    received.push(operation)
    const { op_id, type, payload } = operation
    if (accepted.has(op_id)) return { ...accepted.get(op_id), replayed: true }
    expect(type).toBe('submission.set_status')
    expect(payload).not.toHaveProperty('only_if_no_proposal')
    const { task_id, student_id, status } = payload
    const target = rows.get(rowKey({ entity: 'submission', key: { task_id, student_id } }))
    const result = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
    const base = { op_id, op_type: type, replayed: false, changes: [], warnings: [], result }
    const expectedRev = operation.expect.rev ?? accepted.get(operation.expect.after_op)?.changes[0]?.rev
    const rejection = rejects.get(student_id) ?? (expectedRev === target?.rev ? null : {
      code: 'STALE_STATE', current: { rev: target.rev, value: target.value },
    })
    if (rejection) {
      rejects.delete(student_id)
      const rejected = { ...base, status: 'rejected', class_seq: null, committed_at: null, ...rejection }
      accepted.set(op_id, rejected)
      return rejected
    }
    const changes = target.value.status === status ? [] : [{
      ...target, prev_rev: target.rev, rev: target.rev + 1, prev_value: target.value, last_op_id: op_id,
      value: { ...target.value, status },
    }]
    put(changes)
    result.noop = !changes.length
    const committed = { ...base, status: 'committed', code: 'OK', class_seq: ++sequence, committed_at: serverTime, changes }
    accepted.set(op_id, committed)
    return committed
  }

  await context.route('**/api/v2/**', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const request = route.request().postDataJSON()
    const respond = json => route.fulfill({ json })
    switch (url.pathname) {
      case '/api/v2/read/classes':
        return respond({ server_time: serverTime, classes: [] })
      case '/api/v2/read/state':
      case '/api/v2/read/changes': {
        await reading
        const base = { server_time: serverTime, class_id: request.class_id, class_seq: sequence,
          rows: request.class_id === DEMO_SCOPE.classId ? [...rows.values()] : [],
          legacy_effects: [], payroll: [], agent_batches: [] }
        const stream = { items: [], next: null }
        return respond(url.pathname.endsWith('/state') ? { ...base, transactions: stream, operations: stream }
          : { ...base, full: false, since_seq: request.since_seq, transactions: [], operations: [] })
      }
      case '/api/v2/ops': {
        await sending
        expect(request.class_id).toBe(DEMO_SCOPE.classId)
        const receipts = request.ops.map(receipt)
        if (loseOnce) {
          loseOnce = false
          return route.abort()
        }
        return respond({ server_time: serverTime, class_seq: sequence, receipts })
      }
      default: return route.abort()
    }
  })
  return {
    received, accepted, put, rejects,
    nextRevision(row) { put([row]); sequence++ },
    loseNext() { loseOnce = true },
    holdWrites() {
      let resume
      sending = new Promise(resolve => { resume = resolve })
      return () => { resume(); sending = null }
    },
    holdReads() {
      let resume
      reading = new Promise(resolve => { resume = resolve })
      return () => { resume(); reading = null }
    },
  }
}

async function startSender(page) {
  await page.evaluate(() => window.__pptTest.board.loadConfirmed({ rows: [], token: 'a'.repeat(64) }))
}

for (const [width, height] of [[820, 1180], [1180, 820]]) {
  test(`${width} 真送出、回應遺失後同一編號重送、收回成立與老師先定時舊版拒收`, async ({ page, context }) => {
    const backend = await interceptBackend(context, localOrigin())
    await page.setViewportSize({ width, height })
    await prepare(page, { runningClock: true })
    const { tasks, submissions } = await seed(page, [{ title: taskTitle }])
    backend.put([...tasks, ...submissions])
    await startSender(page)
    await open(page)
    const snapshot = await setup(page, 'inspect')
    const resume = backend.holdWrites()
    const resumeReads = backend.holdReads()
    backend.loseNext()
    await choose(page, '準時').check()
    await card(page, 1).click()
    await expect(card(page, 1)).toContainText('準時，待送')
    const [first] = await queue(page)
    resume()
    await expect.poll(async () => (await queue(page))[0]?.lastCode).toBe('RESPONSE_LOST')
    await expect(card(page, 1)).toContainText('準時，待送')
    await page.clock.fastForward(30_000)
    await expect.poll(() => backend.received.map(op => op.op_id)).toEqual([first.op_id, first.op_id])
    expect(backend.received[0]).toEqual(backend.received[1])
    resumeReads()
    await expect(card(page, 1)).toHaveAccessibleName('1 測試01 準時')

    await cut(card(page, 1), width, '組員卡-收回前')
    await choose(page, '收回').check()
    await card(page, 1).click()
    await expect(card(page, 1)).toHaveAccessibleName('1 測試01 待收')
    await expect(card(page, 1)).toBeDisabled()
    await expect(send(page)).toHaveText('都送出了')
    await cut(card(page, 1), width, '組員卡-收回後')
    const after = await setup(page, 'inspect')
    const accounts = rows => rows.filter(row => row.entity === 'account')
    expect(accounts(after.rows)).toEqual(accounts(snapshot.rows))
    expect(after.rows.find(row => row.entity === 'submission' && row.key.student_id === studentIdOf(1))).toMatchObject({
      rev: 3, value: { status: 'pending', assignment_active: true },
    })
    expect(after.transactions).toEqual(snapshot.transactions)
    expect(after.effects).toEqual(snapshot.effects)
    expect(after.rows.filter(row => row.entity === 'confirmation' && row.value.status === 'pending')).toEqual([])

    await choose(page, '遲交').check()
    await card(page, 1).click()
    await expect(card(page, 1)).toHaveAccessibleName('1 測試01 遲交')
    const resumeWithdraw = backend.holdWrites()
    await choose(page, '收回').check()
    await card(page, 1).click()
    await expect(card(page, 1)).toContainText('待收，待送')
    const [withdraw] = await queue(page)
    const latest = backend.accepted.get(backend.received.at(-1).op_id).changes[0]
    backend.nextRevision({ ...latest, rev: latest.rev + 1, last_op_id: 'teacher-change',
      value: { ...latest.value, status: 'on_time' } })
    resumeWithdraw()
    await expect(card(page, 1)).toContainText('老師已經記過了')
    await page.clock.fastForward(3200)
    await expect(card(page, 1)).toContainText('準時')
    await expect(card(page, 1)).toBeDisabled()
    expect(backend.accepted.get(withdraw.op_id)).toMatchObject({ status: 'rejected', code: 'STALE_STATE' })
    expect((await setup(page, 'inspect')).attention).toHaveLength(1)
    if (screenshots) await writeFile(join(screenshots, '..', 'evidence', `sender-replay-${width}.json`),
      JSON.stringify({ received: backend.received, receipts: [...backend.accepted.values()] }, null, 2))
  })

  test(`${width} 直接拒絕按筆配對，至少三秒，缺少 current 時等待成功讀取，切換後不重播`, async ({ page, context }) => {
    const backend = await interceptBackend(context, localOrigin())
    await page.setViewportSize({ width, height })
    await prepare(page, { runningClock: true })
    const { tasks, submissions } = await seed(page, [{ title: taskTitle }, { title: '另一份作業' }])
    backend.put([...tasks, ...submissions])
    await startSender(page)
    await open(page)
    await choose(page, taskTitle).check()
    const task = tasks[0].key.task_id
    const submission = submissions.find(row => row.key.task_id === task && row.key.student_id === studentIdOf(1))
    const fixed = { ...submission, rev: 2, value: { assignment_active: true, status: 'late' } }
    const unblockRead = backend.holdReads()
    backend.nextRevision(fixed)
    backend.rejects.set(studentIdOf(1), { code: 'INVALID_TRANSITION' })
    await card(page, 1).click()
    await expect(card(page, 1)).toContainText('沒送成，請告訴老師')
    await expect(card(page, 1)).toBeFocused()
    await expect(status(page)).toHaveText('1 測試01 沒送成，請告訴老師')
    await cut(card(page, 1), width, '組員卡-等待讀回')
    await page.clock.fastForward(1500)
    await expect(card(page, 1)).toContainText('沒送成，請告訴老師')
    await page.clock.fastForward(2000)
    await expect(card(page, 1)).toContainText('沒送成，請告訴老師')
    await expect(card(page, 1)).toBeDisabled()
    unblockRead()
    await expect(card(page, 1)).toContainText('遲交')
    await expect(card(page, 1)).toBeDisabled()
    await choose(page, '另一份作業').check()
    await expect(card(page, 1)).toContainText('待收')
    await expect(status(page)).toBeEmpty()
    await choose(page, taskTitle).check()
    await expect(card(page, 1)).toContainText('遲交')
    await expect(status(page)).toBeEmpty()
    const release = backend.holdWrites()
    backend.rejects.set(studentIdOf(2), { code: 'ENTITY_INACTIVE' })
    await card(page, 2).click()
    await expect(card(page, 2)).toContainText('缺交，待送')
    await choose(page, '另一份作業').check()
    release()
    await expect.poll(async () => (await setup(page, 'inspect')).attention.length).toBe(2)
    await expect(card(page, 2)).toContainText('待收')
    await expect(status(page)).toBeEmpty()
    await choose(page, taskTitle).check()
    await expect(card(page, 2)).toContainText('待收')
    await expect(status(page)).toBeEmpty()
    await expect(card(page, 2)).toBeEnabled()
    backend.rejects.set(studentIdOf(2), { code: 'ENTITY_INACTIVE' })
    await card(page, 2).click()
    await expect(card(page, 2)).toContainText('沒送成，請告訴老師')
    const grouped = await setup(page, 'inspect')
    expect(grouped.attention).toHaveLength(3)
    expect(grouped.summary.issues).toBe(2)
    await page.clock.fastForward(3200)
    await expect(status(page)).toBeEmpty()

    const target = submissions.find(row => row.key.task_id === task && row.key.student_id === studentIdOf(3))
    backend.rejects.set(studentIdOf(3), { code: 'ENTITY_INACTIVE', current: {
      rev: 2, value: { ...target.value, assignment_active: false },
    } })
    await card(page, 3).click()
    await expect(card(page, 3)).toContainText('沒送成，請告訴老師')
    await expect(status(page)).toHaveText('3 測試03 沒送成，請告訴老師')
    await cut(card(page, 3), width, '組員卡-其他拒絕')
    await page.clock.fastForward(3000)
    await expect(card(page, 3)).toContainText('沒有這份作業')
    await expect(card(page, 3)).toBeDisabled()
    if (screenshots) await writeFile(join(screenshots, '..', 'evidence', `sender-rejected-${width}.json`),
      JSON.stringify({ receipts: [...backend.accepted.values()], attention: (await setup(page, 'inspect')).attention }, null, 2))
  })
}

test('讀取班級資料失敗後可重讀，成功後恢復作業與小隊', async ({ page }) => {
  await prepare(page)
  await seed(page, [{ title: taskTitle }])
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, ...options) {
      if (mode === 'readonly' && Array.isArray(stores) && stores.includes('readOperations') &&
          stores.includes('needsAttention') && stores.includes('deviceSettings')) {
        IDBDatabase.prototype.transaction = transaction
        throw new Error('測試注入班級資料讀取失敗')
      }
      return transaction.call(this, stores, mode, ...options)
    }
  })

  await open(page)
  const main = screen(page).getByRole('main')
  await expect(main.getByText('讀不到班級資料')).toBeVisible()
  await expect(screen(page).getByRole('button', { name: '退出' })).toBeEnabled()
  await main.getByRole('button', { name: '再試一次', exact: true }).click()
  await expect(choose(page, taskTitle)).toBeVisible()
  await expect(choose(page, '全班')).toBeVisible()
  await expect(main.getByText('讀不到班級資料')).toHaveCount(0)
})
