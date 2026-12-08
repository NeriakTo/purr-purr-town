import process from 'node:process'
import { Buffer } from 'node:buffer'
import ExcelJS from 'exceljs'
import { expect, test } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'
import { saveTestPin } from './pin-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

test.use({ timezoneId: 'Asia/Taipei' })

const entry = '[data-ppt-function="history"]'
const listEntry = '[data-ppt-map-list-function="history"]'
const date = new Date('2026-11-30T04:00:00Z')
const taskId = 'history-work'
const day = '2026-11-29'
const effectId = 'history-effect'
const title = '測試作業ABC'
const rootOf = page => page.getByRole('dialog', { name: '村莊歷史', exact: true })
const questionOf = page => page.getByRole('alertdialog', { name: '這是舊版留下的紀錄' })
const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const snapshot = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const cardOf = (root, id = taskId) => root.locator('[data-history-card="' + id + '"]')
const mark = (card, state, name = '測試01') => button(card, new RegExp(name + '.*記成' + state))
const task = (task_id, fields) => ({
  entity: 'task', key: { task_id }, rev: 1,
  value: { title, task_type: '作業', due_on: day, published_on: '2026-11-28', voided: false, ...fields },
})
const submission = (seat, status, extra = {}) => ({
  entity: 'submission', key: { task_id: taskId, student_id: studentIdOf(seat) }, rev: 1,
  value: { status, assignment_active: true, ...extra },
})
const rows = [
  task(taskId), task('old-correction', { title: '測試訂正01', task_type: '訂正', due_on: '2026-11-25' }),
  task('today', { title: '測試今日01', due_on: '2026-11-30' }),
  task('future', { title: '測試未來01', due_on: '2026-12-01' }),
  task('voided', { title: '測試作廢01', voided: true }),
  submission(1, 'missing'), submission(2, 'on_time'), submission(3, 'missing'), submission(9, 'pending', { assignment_active: false }),
  { entity: 'correction', key: { correction_id: 'test-round-2' }, rev: 1,
    value: { task_id: taskId, student_id: studentIdOf(1), status: 'required', round: 2 } },
  ...[7, 8].map((seat, index) => {
    const row = DEMO_ROWS.find(item => item.entity === 'student' && item.key.student_id === studentIdOf(seat))
    return { ...row, rev: 2, value: { ...row.value, enrollment_status: ['home_study', 'transferred'][index] } }
  }),
]

const candidate = (transaction_id, reason, effective_amount, flags) => ({
  transaction_id, reason, effective_amount, effective_at: '2026-11-27T16:00:00Z', ...flags,
})
const candidates = [
  candidate('first', '測試其他扣分', -8, { suggested: true, default_listed: false }),
  candidate('missing', '作業缺交', -7, { default_listed: true }),
  candidate('late', '作業遲交', -4, { default_listed: true }),
]
const effect = {
  effect_id: effectId, student_id: studentIdOf(1), task_id: taskId, status: 'legacy_unresolved', candidates,
}
const secondEffect = { ...effect, effect_id: 'history-effect-02', student_id: studentIdOf(3), candidates: [] }
const effects = [effect, secondEffect]

async function enter(page, { width = 1180, section = 'work', demo, connected = false, legacy = effects, injected = rows } = {}) {
  const origin = new URL('http://127.0.0.1:' + process.env.PPT_E2E_WEB_PORT)
  expect(origin.hostname).toBe('127.0.0.1')
  await page.clock.setFixedTime(date)
  await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1440 ? 900 : 820 })
  await page.goto(demo ? './?demo=1' + (demo === 'scenario' ? '&scenario=village-history' : '') : './')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  if (!demo) {
    await page.evaluate(async ({ injected, connected, legacy }) => {
      const { demoClass, board } = window.__pptTest
      await demoClass.enter()
      await board.loadConfirmed({ rows: injected, legacyEffects: legacy,
        ...(connected ? { token: 'a'.repeat(64) } : {}) })
    }, { injected, connected, legacy })
  }
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(section => window.__pptTest.shell.navigate(section), section)
}

async function open(page, selector = entry, { archive = true } = {}) {
  if (selector === entry && await page.locator('[data-page="work"]').isVisible()) await revealWorkFunctions(page)
  if (selector.startsWith('[')) await page.locator(`${selector}:visible`).click()
  else await button(page, selector).click()
  const root = rootOf(page)
  if (archive) {
    await button(root, '過期任務').click()
    await expect(root.getByLabel('搜尋任務名稱')).toBeVisible({ timeout: 1800 })
  }
  return root
}

async function expand(root, id = taskId) {
  const card = cardOf(root, id)
  await button(card, '展開').click()
  return card
}

async function ask(page, card, state = '準時', name = '測試01') {
  await mark(card, state, name).click()
  const question = questionOf(page)
  await expect(question).toBeVisible()
  return question
}

async function update(page, changes) {
  await page.evaluate(changes => window.__pptTest.board.loadConfirmed(changes), changes)
}

async function checkMeasure(panel) {
  const result = await panel.evaluate(async node => {
    await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {})))
    const visible = el => el.getClientRects().length > 0 && !el.closest('[inert]')
    const targetSizes = [...node.querySelectorAll('button, select, input:not([type="radio"]):not([type="checkbox"]), label:has(input:is([type="radio"],[type="checkbox"]))')]
      .filter(visible).map(el => {
        const { width, height } = el.getBoundingClientRect()
        return [width, height]
      })
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    const fontSizes = []
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (text.textContent.trim() && visible(text.parentElement)) fontSizes.push(parseFloat(getComputedStyle(text.parentElement).fontSize))
    }
    return {
      width: Math.min(...targetSizes.map(size => size[0])),
      height: Math.min(...targetSizes.map(size => size[1])),
      font: Math.min(...fontSizes),
      overflow: [document.documentElement, node, ...node.querySelectorAll('.ppt-history__scroll, .ppt-history__candidates')]
        .map(el => el.scrollWidth - el.clientWidth),
    }
  })
  expect(result.width).toBeGreaterThanOrEqual(44)
  expect(result.height).toBeGreaterThanOrEqual(44)
  expect(result.font).toBeGreaterThanOrEqual(12)
  expect(result.overflow.every(value => value === 0)).toBe(true)
  return result
}

const shot = async (page, panel, width, name) => {
  const measurements = await checkMeasure(panel)
  if (process.env.PPT_HISTORY_SHOT_DIR) {
    console.info('歷史截圖量測', JSON.stringify({ name, ...measurements, viewportWidth: width }))
    await page.screenshot({ path: process.env.PPT_HISTORY_SHOT_DIR + '/' + width + '-' + name + '.png', animations: 'disabled' })
    if (width !== 390 && ['平常', '補登之後'].includes(name)) {
      const viewport = page.viewportSize()
      const full = await page.addStyleTag({ content: `
        .ppt-dialog:has(> .ppt-dialog__body > .ppt-history) { height: auto; max-height: none; margin-inline: auto; }
        .ppt-dialog:has(> .ppt-dialog__body > .ppt-history) > .ppt-dialog__body, .ppt-history__scroll { overflow: visible; }
        .ppt-dialog-backdrop:has(.ppt-history) { position: absolute; bottom: auto; display: block; }
      ` })
      try {
        const height = await panel.evaluate(element => element.scrollHeight)
        await page.setViewportSize({ width, height: Math.max(height + 48, viewport.height) })
        await panel.screenshot({ path: process.env.PPT_HISTORY_SHOT_DIR + '/' + width + '-' + name + '-視窗.png', animations: 'disabled' })
      } finally {
        await full.evaluate(element => element.remove())
        await page.setViewportSize(viewport)
      }
    }
  }
}

async function shotAtWidths(page, panel, name) {
  if (!process.env.PPT_HISTORY_SHOT_DIR) return
  const viewport = page.viewportSize()
  for (const [width, height] of [[1180, 820], [1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await shot(page, panel, width, name)
  }
  await page.setViewportSize(viewport)
}

for (const [name, width, section, selector] of [
  ['工作頁首', 1180, 'work', entry],
  ['地圖設施', 1180, 'map', entry],
  ['地圖清單', 390, 'map', listEntry],
]) {
  test(name + '開正式的 M 級內容，鍵盤與關閉還焦', async ({ page }) => {
    await enter(page, { width, section })
    const root = await open(page, selector, { archive: false })
    const todayTab = button(root, '小野做了什麼')
    const archiveTab = button(root, '過期任務')
    await expect(root).toHaveClass(/ppt-dialog--m\b/)
    await expect(button(root, '關閉')).toBeFocused()
    await expect(todayTab).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Tab')
    await expect(todayTab).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(archiveTab).toBeFocused()
    await archiveTab.click()
    await expect(archiveTab).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(todayTab).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(root, '關閉')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(todayTab).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(archiveTab).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(root.getByLabel('搜尋任務名稱')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(archiveTab).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(todayTab).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(root, '關閉')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(root).toHaveCount(0)
    const opener = section === 'work' ? button(page, '更多功能') : page.locator(selector)
    await expect(opener).toBeFocused()
  })
}

test('篩選、姓名、完成口徑、展開觸底、空結果與缺版操作', async ({ page }) => {
  await enter(page, { injected: rows })
  await page.evaluate(({ scope, row }) => window.__pptTest.taskOverview.applyReceipt(scope, {
    status: 'committed', class_seq: 2, changes: [{ ...row, prev_rev: 1, rev: 2 }],
  }), { scope: DEMO_SCOPE, row: task('unknown', { title: '測試未讀完01' }) })
  const root = await open(page)
  await expect(root.getByText('共3份作業')).toBeVisible()
  await expect(root.getByText('測試今日01')).toHaveCount(0)
  await expect(root.getByText('測試未來01')).toHaveCount(0)
  await expect(root.getByText('測試作廢01')).toHaveCount(0)
  const search = root.getByLabel('搜尋任務名稱')
  await search.fill('  abc  ')
  await expect(root.getByText('共1份作業')).toBeVisible()
  const card = await expand(root)
  await expect(mark(card, '準時', '測試25')).toHaveCount(1)
  await mark(card, '準時', '測試25').scrollIntoViewIfNeeded()
  await expect(card.getByText('測試07', { exact: true })).toHaveCount(0)
  await expect(card.getByText('測試08', { exact: true })).toHaveCount(0)
  await expect(card.getByText('測試09', { exact: true })).toHaveCount(0)
  await search.fill('')
  await root.getByLabel('任務類型').selectOption('訂正')
  await expect(cardOf(root, 'old-correction').getByText('舊資料')).toBeVisible()
  await root.getByLabel('起', { exact: true }).fill(day)
  await expect(root.getByText('搜尋無結果')).toBeVisible()
  await root.getByLabel('迄', { exact: true }).fill('2026-11-28')
  await expect(root.getByText('起日不得晚於迄日。')).toBeVisible()
  await root.getByLabel('起', { exact: true }).fill('')
  await root.getByLabel('迄', { exact: true }).fill('')
  await root.getByLabel('任務類型').selectOption('')
  const incomplete = cardOf(root, 'unknown')
  await expect(button(incomplete, '匯出')).toBeDisabled()
  await button(incomplete, '展開').click()
  await expect(button(incomplete, '批次操作')).toBeDisabled()
})

test('匯出的工作簿只用確認資料與最高輪訂正，待送不入檔', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const card = await expand(root)
  await mark(card, '補交').click()
  await expect(mark(card, '補交')).toHaveAttribute('aria-pressed', 'true')
  const downloadEvent = page.waitForEvent('download')
  await button(card, '匯出').click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toBe('測試班-' + title + '-' + day + '.xlsx')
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
  expect(sheet.getRow(1).getCell(1).value).toBe(['測試班', title, day].join(' · '))
  expect(sheet.getRow(3).values.slice(1)).toEqual(['座號', '姓名', '繳交狀態', '訂正'])
  expect(sheet.getRow(4).values.slice(1)).toEqual([1, '測試01', '缺交', '第 2 輪 要訂正'])
})

for (const [label, status] of [['準時', 'on_time'], ['遲交', 'late'], ['缺交', 'missing'], ['請假', 'leave'],
  ['免交', 'exempt'], ['補交', 'makeup'], ['待收', 'pending']]) {
  test('單列 ' + label + ' 用 OP-14、同值不重送、待送版號沿原尾筆', async ({ page }) => {
    await enter(page)
    const root = await open(page)
    const card = await expand(root)
    const name = status === 'makeup' ? '測試01' : '測試04'
    if (status === 'pending') await mark(card, '準時', name).click()
    await mark(card, label, name).click()
    await expect(mark(card, label, name)).toHaveAttribute('aria-pressed', 'true')
    await mark(card, label, name).click()
    const data = await snapshot(page)
    expect(data.queue).toHaveLength(status === 'pending' ? 2 : 1)
    const op = data.queue.at(-1)
    expect(op).toMatchObject({ type: 'submission.set_status',
      payload: { task_id: taskId, student_id: studentIdOf(status === 'makeup' ? 1 : 4), status },
      expect: status === 'pending' ? { after_op: data.queue[0].op_id } : { rev: status === 'makeup' ? 1 : 0 },
    })
    await expect(questionOf(page)).toHaveCount(0)
  })
}

test('批次可改既有狀態，勾選鍵盤、選取快照、跳過舊資料及取消還焦', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const card = await expand(root)
  const batch = button(card, '批次操作')
  await batch.click()
  await button(card, '全選').click()
  await expect(card.getByRole('checkbox', { name: /測試02/ })).toBeChecked()
  await button(card, '取消全選').click()
  const person = card.getByRole('checkbox', { name: /測試02/ })
  await expect(person).not.toBeChecked()
  await person.focus()
  await page.keyboard.press('Space')
  await card.getByRole('checkbox', { name: /測試01/ }).check()
  await button(card, '免交').click()
  await expect(root.getByText('1位有舊資料，要逐一回答')).toBeVisible()
  await expect(mark(card, '缺交')).toHaveAttribute('aria-pressed', 'true')
  await expect(mark(card, '免交', '測試02')).toHaveAttribute('aria-pressed', 'true')
  expect((await snapshot(page)).queue).toMatchObject([
    { type: 'submission.set_status', payload: { student_id: studentIdOf(2), status: 'exempt' }, expect: { rev: 1 } },
  ])
  await expect(batch).toBeFocused()
  await batch.click()
  await card.getByRole('checkbox', { name: /測試04/ }).check()
  await update(page, { rows: [submission(4, 'late')], class_seq: 2 })
  await button(card, '請假').click()
  await expect(root.getByText('已有較新的紀錄，請核對目前狀態。')).toBeVisible()
  expect((await snapshot(page)).queue).toHaveLength(1)
  await button(card, '取消').click()
  await expect(batch).toBeFocused()
})

test('候選無預選，鍵盤展開其他扣分，隱藏選擇清掉；取消與 Esc 不寫入', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const card = await expand(root)
  const question = await ask(page, card)
  const confirm = button(question, '確定並改狀態')
  await expect(question).toBeFocused()
  await expect(question.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(confirm).toBeDisabled()
  await expect(question.getByText('測試其他扣分')).toHaveCount(0)
  await expect(question.getByRole('radio')).toHaveCount(3)
  const all = question.getByRole('checkbox', { name: '也列其他扣分' })
  await all.focus()
  await page.keyboard.press('Space')
  await expect(question.getByRole('radio').first()).toHaveAccessibleName(/測試其他扣分.*轉換時推薦/)
  await question.getByRole('radio').first().check()
  await expect(confirm).toBeEnabled()
  await all.uncheck()
  await expect(confirm).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(question).toHaveCount(0)
  await expect(mark(card, '準時')).toBeFocused()
  await ask(page, card)
  await button(question, '取消').click()
  await expect(mark(card, '準時')).toBeFocused()
  expect((await snapshot(page)).queue).toHaveLength(0)
})

test('補交連結必選扣分類別，空候選可答沒有扣分，離班關父子窗', async ({ page }) => {
  await enter(page, { injected: [...rows.filter(row => row !== rows[5]), submission(1, 'makeup')] })
  const root = await open(page)
  const card = await expand(root)
  const question = await ask(page, card)
  await question.getByRole('radio', { name: /作業缺交/ }).check()
  await expect(question.getByText('原本是哪種扣分？')).toBeVisible()
  const confirm = button(question, '確定並改狀態')
  await expect(confirm).toBeDisabled()
  await question.getByRole('radio', { name: '缺交扣分', exact: true }).check()
  await expect(confirm).toBeEnabled()
  await confirm.click()
  await expect(question).toHaveCount(0)
  expect((await snapshot(page)).queue[0].payload).toEqual({
    effect_id: effectId, resolution: 'link', transaction_id: 'missing', event: 'submission.missing',
  })
  await ask(page, card, '準時', '測試03')
  await expect(question.getByRole('radio')).toHaveCount(1)
  await question.getByRole('radio', { name: '沒有扣分' }).check()
  await expect(confirm).toBeEnabled()
  await expect(question.getByText('原本是哪種扣分？')).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
  await expect(root).toHaveCount(0)
  await expect(question).toHaveCount(0)
})

test('另一分頁變更候選，問題需重開才可送，原選擇不套用', async ({ page, context }) => {
  await enter(page)
  const root = await open(page)
  const card = await expand(root)
  const question = await ask(page, card)
  await question.getByRole('radio', { name: /作業缺交/ }).check()
  const second = await context.newPage()
  await second.goto('./')
  await second.waitForFunction(() => Boolean(window.__pptTest?.board))
  await update(second, { scope: DEMO_SCOPE, rows: [], class_seq: 2,
    legacyEffects: [{ ...effect, candidates: candidates.filter(item => item.transaction_id !== 'missing') }] })
  await button(question, '確定並改狀態').click({ force: true }).catch(() => {})
  await expect(question).toHaveCount(0)
  await expect(root.getByText('已有較新的紀錄，請核對目前狀態。')).toBeVisible()
  expect((await snapshot(page)).queue).toHaveLength(0)
  await ask(page, card)
  await expect(question.getByRole('radio', { name: /作業缺交/ })).toHaveCount(0)
})

test('已鎖 PIN 仍可補登，未建成停用且不寫入', async ({ page }) => {
  await enter(page, { demo: 'scenario' })
  await saveTestPin(page)
  await button(page.locator('.ppt-work-topbar'), '已解鎖').click()
  const root = await open(page)
  const card = await expand(root, 'history-demo-work')
  await mark(card, '補交').click()
  await expect(root.getByText('待送 1')).toBeVisible()
  await page.evaluate(() => window.__pptTest.passport.lock())
  await expect(root.getByText('這個班沒有建成，不能再記')).toBeVisible()
  await expect(mark(card, '準時')).toBeDisabled()
  expect((await snapshot(page)).queue).toHaveLength(1)
})

test('示範情境只有示範模式播種，預設空狀態且重載保留整組同編號', async ({ page, context }) => {
  const clean = await context.newPage()
  await skipDefaultDemoTasks(clean)
  await enter(clean, { demo: 'default' })
  await expect((await open(clean)).getByText('沒有已過期的歷史任務')).toBeVisible()
  await clean.close()
  await page.goto('./?scenario=village-history')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  expect(await page.locator('.ppt-class-name').count()).toBe(0)
  const network = []
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/v2/')) network.push(request.url()) })
  await enter(page, { demo: 'scenario' })
  const root = await open(page)
  const card = await expand(root, 'history-demo-work')
  const question = await ask(page, card)
  await question.getByRole('radio', { name: '沒有扣分' }).check()
  await button(question, '確定並改狀態').click()
  await expect(root.getByText('待送 2')).toBeVisible()
  await expect(button(root, '復原')).toHaveCount(0)
  const before = (await snapshot(page)).queue
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await expect.poll(async () => (await snapshot(page)).queue).toEqual(before)
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  const next = await expand(await open(page), 'history-demo-work')
  await expect(mark(next, '缺交')).toBeDisabled()
  expect(network).toEqual([])
})

for (const width of [1180, 1440, 390]) {
  test(width + ' 寬的畫面文字、可點大小、字級及零水平溢出', async ({ page }) => {
    await enter(page, { width, section: width === 390 ? 'map' : 'work' })
    const root = await open(page, width === 390 ? listEntry : entry)
    if (width === 390) await shot(page, root, width, '平常')
    const card = await expand(root)
    await shot(page, root, width, width === 390 ? '展開一張卡' : '平常')
    const question = await ask(page, card)
    await expect(question).not.toContainText(/只列這份作業|先選一筆|寫座號/)
    await shot(page, question, width, '舊資料提問')
    const all = question.getByRole('checkbox', { name: '也列其他扣分' })
    await all.check()
    await shot(page, question, width, '舊資料全部候選')
    await question.getByRole('radio', { name: /作業缺交/ }).check()
    await shot(page, question, width, '舊資料選了候選')
    await button(question, '取消').click()
    await mark(card, '補交').click()
    await expect(root.getByText('待送 1')).toBeVisible()
    await expect(root).not.toContainText(/已過期任務補登|其餘.*照樣|不寫姓名|待決|匯出任務狀態/)
    await shot(page, root, width, '補登之後')
    await button(card, '批次操作').click()
    await shot(page, root, width, '批次')
    await root.getByLabel('搜尋任務名稱').fill('測試無結果')
    await shot(page, root, width, '空結果')
  })
}

async function controlled(context, mode) {
  const origin = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(origin.hostname).toBe('127.0.0.1')
  const sent = []
  const reads = []
  const cancels = []
  const receipts = new Map()
  const live = new Map([[studentIdOf(1), submission(1, 'missing')], [studentIdOf(2), submission(2, 'on_time')]])
  let classSeq = 1
  let unresolved = effects
  let failOnce = mode === 'retry'
  let waitForDerived = mode === 'partial'
  const waiting = Promise.withResolvers()
  const serverTime = date.toISOString()

  function finish(op, code, patch) {
    const previous = live.get(op.payload.student_id ?? studentIdOf(1))
    const change = patch && { ...previous, prev_rev: previous.rev, rev: previous.rev + 1,
      prev_value: previous.value, last_op_id: op.op_id, value: { ...previous.value, ...patch } }
    if (change) live.set(change.key.student_id, change)
    const status = code === 'OK' ? 'committed' : code === 'OP_CANCELLED' ? 'cancelled' : 'rejected'
    const linkedStatus = op.type === 'submission.set_status' && mode === 'link' && op.payload.student_id === studentIdOf(1)
    const result = { noop: false, transactions: linkedStatus ? ['refund'] : [], effects_added: [],
      effects_reversed: linkedStatus ? [{ event: 'submission.missing', subject_key: taskId, effective_amount: -7 }] : [] }
    const receipt = { op_id: op.op_id, status, code, replayed: false, changes: change ? [change] : [],
      class_seq: code === 'OK' ? ++classSeq : null, committed_at: code === 'OK' ? serverTime : null,
      warning: null, warnings: linkedStatus ? [{ code: 'LEGACY_DAY_NO_DAILY_QUEST' }] : [], result,
      ...(code === 'UNDO_CONFLICT' ? { current: { reason: 'basis_changed', last_op_id: 'other-resolve',
        rev: 3, value: { status: 'makeup' } } } : {}) }
    receipts.set(op.op_id, receipt)
    return receipt
  }

  await context.route(origin.origin + '/api/v2/**', async route => {
    const { pathname } = new URL(route.request().url())
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: serverTime, ...json } })
    if (pathname.endsWith('/read/classes')) return send({ classes: [] })
    if (pathname.endsWith('/read/state') || pathname.endsWith('/read/changes')) {
      reads.push(body)
      if (waitForDerived && classSeq > 1) await waiting.promise
      const full = pathname.endsWith('/state')
      return send({ class_id: body.class_id, class_seq: classSeq,
        rows: [...DEMO_ROWS, ...rows.filter(row => row.entity !== 'submission' ||
          !live.has(row.key.student_id)), ...live.values()],
        legacy_effects: unresolved, payroll: [], agent_batches: [],
        ...(full ? { operations: { items: [], next: null }, transactions: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, operations: [], transactions: [] }),
      })
    }
    if (pathname.endsWith('/ops/lookup')) return send({
      class_seq: classSeq, results: body.op_ids.map(id => receipts.get(id)).filter(Boolean),
    })
    if (pathname.endsWith('/ops/cancel')) {
      cancels.push(body)
      const original = sent.flatMap(item => item.ops).find(op => op.op_id === body.op_id)
      const receipt = mode === 'cancel' ? finish(original, 'OP_CANCELLED') : finish(original, 'OK', { status: 'makeup' })
      return send({ receipt, class_seq: classSeq })
    }
    if (!pathname.endsWith('/ops')) return route.abort()
    sent.push(body)
    if (failOnce || (['cancel', 'race'].includes(mode) && body.ops[0].type === 'submission.set_status')) {
      failOnce = false
      return route.abort('failed')
    }
    const results = body.ops.map(op => {
      if (op.type === 'legacy_effect.resolve') {
        if (mode === 'reject') {
          unresolved = [{ ...effect, candidates: candidates.filter(item => item.transaction_id !== 'missing') }, secondEffect]
          return finish(op, 'TX_NOT_REVERSIBLE')
        }
        unresolved = [{ ...effect, status: 'dismissed', candidates: [] }, secondEffect]
        return finish(op, 'OK', {})
      }
      if (op.type === 'op.undo') {
        return mode === 'undo-conflict' ? finish(op, 'UNDO_CONFLICT') : finish(op, 'OK', { status: 'missing' })
      }
      if (mode === 'reject' || (mode === 'partial' && sent.length === 1) ||
          (mode === 'batch' && op.payload.student_id === studentIdOf(2))) return finish(op, 'STALE_STATE')
      return finish(op, 'OK', { status: op.payload.status })
    })
    return send({ receipts: results, class_seq: classSeq })
  })
  return {
    sent, reads, cancels, receipts,
    release() { waitForDerived = false; waiting.resolve() },
  }
}

for (const [mode, decision] of [['link', 'link'], ['none', 'none'], ['partial', 'none'], ['reject', 'link']]) {
  test('雙筆收據 ' + mode + ' 同請求、各自結算、重讀與復原只指 OP-14', async ({ page, context }) => {
    const server = await controlled(context, mode)
    await enter(page, { connected: true })
    const root = await open(page)
    const card = await expand(root)
    const question = await ask(page, card)
    await question.getByRole('radio', { name: decision === 'link' ? /作業缺交/ : '沒有扣分' }).check()
    const confirm = button(question, '確定並改狀態')
    await confirm.evaluate(element => { element.click(); element.click() })
    await expect(question).toHaveCount(0)
    await expect.poll(() => server.sent.length).toBe(1)
    const [request] = server.sent
    expect(request.class_id).toBe(DEMO_SCOPE.classId)
    expect(request.batch_id).toBeTruthy()
    expect(request.ops).toHaveLength(2)
    const [resolution, status] = request.ops
    expect(resolution).toMatchObject({ type: 'legacy_effect.resolve', expect: { rev: 1 } })
    expect(resolution.payload).toEqual({ effect_id: effectId, resolution: decision,
      ...(decision === 'link' ? { transaction_id: 'missing' } : {}) })
    expect(status).toMatchObject({ type: 'submission.set_status', expect: { after_op: resolution.op_id },
      client_seq: resolution.client_seq + 1, payload: { task_id: taskId, student_id: studentIdOf(1), status: 'on_time' } })
    if (mode === 'partial') {
      await expect(root.getByText('這筆舊扣分已裁決，狀態未改成。')).toBeVisible()
      await expect(root.getByText('已成立 1 筆')).toBeVisible()
      await expect(mark(card, '準時')).toBeDisabled()
      await page.keyboard.press('Escape')
      const reopened = await expand(await open(page))
      await expect(mark(reopened, '準時')).toBeDisabled()
      server.release()
      await expect(mark(reopened, '準時')).toBeEnabled()
      await mark(reopened, '準時').click()
      await expect.poll(() => server.sent.length).toBe(2)
      expect(server.sent[1].ops).toMatchObject([{ type: 'submission.set_status', expect: { rev: 2 } }])
      return
    }
    if (mode === 'reject') {
      await expect(root.getByText('這一筆扣分現在不能連結，請重新選擇。')).toBeVisible()
      await expect(button(root, '復原')).toHaveCount(0)
      await expect.poll(async () => (await snapshot(page)).attention.map(item => item.code).sort())
        .toEqual(['STALE_STATE', 'TX_NOT_REVERSIBLE'])
      await expect(mark(card, '缺交')).toHaveAttribute('aria-pressed', 'true')
      await shotAtWidths(page, root, '拒收')
      await ask(page, card)
      await expect(question.getByRole('radio', { name: /作業缺交/ })).toHaveCount(0)
      return
    }
    await expect(root.getByText('已成立 2 筆')).toBeVisible()
    await expect(mark(card, '準時')).toHaveAttribute('aria-pressed', 'true')
    await expect(root.getByText('退回 7 分')).toHaveCount(mode === 'link' ? 1 : 0)
    await expect(root.getByText('這一天的每日獎勵不會自動補發')).toHaveCount(mode === 'link' ? 1 : 0)
    if (mode === 'link') await shotAtWidths(page, root, '補登成立')
    await button(root, '復原').click()
    await expect.poll(() => server.sent.length).toBe(2)
    expect(server.sent[1].ops).toMatchObject([{ type: 'op.undo', payload: { target_op_id: status.op_id } }])
    await expect(root.getByText('已復原 1 筆')).toBeVisible()
    if (mode === 'link') await shotAtWidths(page, root, '復原')
  })
}

test('受控批次部分拒收保留成功列，拒收只回退原列', async ({ page, context }) => {
  const server = await controlled(context, 'batch')
  await enter(page, { connected: true })
  const root = await open(page)
  const card = await expand(root)
  await button(card, '批次操作').click()
  for (const name of [/測試01/, /測試02/]) await card.getByRole('checkbox', { name }).check()
  await button(card, '補交').click()
  await expect(root.getByText('已成立 1 筆')).toBeVisible()
  await expect(root.getByText('有變更未送成。')).toBeVisible()
  await expect(mark(card, '補交')).toHaveAttribute('aria-pressed', 'true')
  await expect(mark(card, '準時', '測試02')).toHaveAttribute('aria-pressed', 'true')
  expect(server.sent[0].ops.map(op => op.expect)).toEqual([{ rev: 1 }, { rev: 1 }])
})

test('雙筆第一次斷線，重載後原編號與次序重送', async ({ page, context }) => {
  const server = await controlled(context, 'retry')
  await enter(page, { connected: true })
  const root = await open(page)
  const card = await expand(root)
  const question = await ask(page, card)
  await question.getByRole('radio', { name: '沒有扣分' }).check()
  await button(question, '確定並改狀態').click()
  await expect.poll(() => server.sent.length).toBeGreaterThanOrEqual(1)
  await page.clock.setFixedTime(new Date(date.getTime() + 60_000))
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await expect.poll(() => server.sent.length).toBeGreaterThanOrEqual(2)
  expect(server.sent[1]).toEqual(server.sent[0])
})

for (const mode of ['cancel', 'race']) {
  test('復原待送 ' + mode + ' 保持原編號，晚成立跨關窗只補一筆 OP-50', async ({ page, context }) => {
    const server = await controlled(context, mode)
    await enter(page, { connected: true })
    const root = await open(page)
    const card = await expand(root)
    await mark(card, '補交').click()
    await expect(root.getByText('待送 1')).toBeVisible()
    await expect.poll(() => server.sent.length).toBeGreaterThanOrEqual(1)
    const opId = server.sent[0].ops[0].op_id
    await button(root, '復原').click()
    await page.keyboard.press('Escape')
    await expect.poll(() => server.cancels.map(body => body.op_id)).toEqual([opId])
    const reopened = await expand(await open(page))
    await expect(mark(reopened, '缺交')).toHaveAttribute('aria-pressed', 'true')
    const undos = () => server.sent.flatMap(body => body.ops).filter(op => op.type === 'op.undo')
    await expect.poll(() => undos().map(op => op.payload.target_op_id)).toEqual(mode === 'race' ? [opId] : [])
  })
}

test('補交後另筆裁決推進版本，復原衝突只提供直接改狀態', async ({ page, context }) => {
  const server = await controlled(context, 'undo-conflict')
  await enter(page, { connected: true })
  const root = await open(page)
  const card = await expand(root)
  await mark(card, '補交').click()
  await expect(root.getByText('已成立 1 筆')).toBeVisible()
  const confirmed = server.receipts.get(server.sent[0].ops[0].op_id).changes[0]
  await update(page, { class_seq: 3, rows: [{ ...confirmed, rev: 3, last_op_id: 'other-resolve' }],
    legacyEffects: [{ ...effect, status: 'dismissed', candidates: [] }], operations: [
      { op_id: 'other-resolve', class_seq: 3, type: 'legacy_effect.resolve', subject: { effect_id: effectId } },
    ] })
  await button(root, '復原').click()
  await expect(page.getByText('這筆舊紀錄的扣分已經裁決，請直接改狀態')).toBeVisible()
  await button(page, '去改狀態').click()
  await expect(mark(card, '準時')).toBeFocused()
  expect(server.sent.flatMap(body => body.ops).map(op => op.type)).toEqual(['submission.set_status', 'op.undo'])
})
