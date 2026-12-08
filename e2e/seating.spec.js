import { Buffer } from 'node:buffer'
import process from 'node:process'
import ExcelJS from 'exceljs'
import { expect, test } from '@playwright/test'
import { controlHitArea, undersizedControls } from './appearance-hit-area.js'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { revealWorkFunctions } from './work-menu-fixture.js'
import { saveTestPin } from './pin-fixture.js'

const key = { class_id: DEMO_SCOPE.classId }
const baseValue = {
  rows: 6, cols: 8, view: 'teacher', seats: { '0_0': studentIdOf(1), '0_1': studentIdOf(2) },
  objects: { '0_2': 'door' }, custom_objects: [],
}
const seatingRow = (value = baseValue, rev = 1) => ({ entity: 'seating', key, rev, value })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const editor = page => page.getByRole('dialog', { name: '座位表', exact: true })
const position = (root, row, col) => root.locator(`[data-seating-position="${row}_${col}"]`)
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const close = root => button(root, '關閉')

async function enter(page, { demo = false, value = baseValue, section = 'work', width = 1180,
  height = width === 390 ? 844 : 820, connected = false, students = [] } = {}) {
  await page.setViewportSize({ width, height })
  await page.goto(demo ? './?demo=1' : './')
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  if (!demo) {
    await page.evaluate(async () => { await window.__pptTest.demoClass.enter() })
    await page.evaluate(({ rows, connected }) => window.__pptTest.board.loadConfirmed({
      rows, ...(connected ? { token: 'a'.repeat(64) } : {}),
    }), { rows: [...students, ...(value === null ? [] : [seatingRow(value)])], connected })
  }
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(section => window.__pptTest.shell.navigate(section), section)
}

const search = root => root.getByLabel('搜尋還沒入座的學生')
const item = (root, name) => root.getByRole('button', { name, exact: true })
const viewDirection = root => root.getByRole('button', { name: /切換為.*視角/ })

async function openEditor(page, selector = '[data-ppt-function="seating"]') {
  if (selector === '[data-ppt-function="seating"]' && await page.locator('[data-page="work"]').count()) {
    await revealWorkFunctions(page)
    await page.locator(selector + ':visible').click()
  } else await page.locator(selector).click()
  const root = editor(page)
  await expect(root.getByRole('heading', { name: '座位表' })).toBeVisible()
  await expect(position(root, 0, 0)).toBeVisible({ timeout: 3000 })
  return root
}

for (const [title, width, section, selector] of [
  ['工作頁首', 1180, 'work', '[data-ppt-function="seating"]'],
  ['地圖設施', 1180, 'map', '[data-ppt-function="seating"]'],
  ['390 地圖清單', 390, 'map', '[data-ppt-map-list-function="seating"]'],
]) {
  test(`${title}全螢幕，唯一標題、背景停用、關閉後還焦`, async ({ page }) => {
    await enter(page, { width, section })
    const root = await openEditor(page, selector)
    expect(await root.boundingBox()).toEqual({ x: 0, y: 0, width, height: width === 390 ? 844 : 820 })
    await expect(root.locator('h2')).toHaveCount(1)
    await expect(page.locator('[data-page]').locator('xpath=ancestor-or-self::*[@inert]').first()).toBeAttached()
    await close(root).focus()
    await page.keyboard.press('Tab')
    await expect(root.locator(':focus')).toBeAttached()
    await close(root).click()
    const opener = section === 'work' ? page.getByRole('button', { name: '更多功能' }) : page.locator(selector)
    await expect(opener).toBeFocused()
  })
}

test('滑鼠拖曳放入候補與互換兩位學生', async ({ page }) => {
  await enter(page)
  const root = await openEditor(page)
  const from = item(root, '3號 測試03')
  const target = position(root, 1, 0)
  const a = await from.boundingBox()
  const b = await target.boundingBox()
  await page.mouse.move(a.x + 15, a.y + 15)
  await page.mouse.down()
  await page.mouse.move(b.x + 20, b.y + 20, { steps: 16 })
  await page.mouse.up()
  await expect(target).toHaveText('3號 測試03')
  const first = position(root, 0, 0)
  const second = position(root, 0, 1)
  const x = await first.boundingBox()
  const y = await second.boundingBox()
  await page.mouse.move(x.x + 20, x.y + 20)
  await page.mouse.down()
  await page.mouse.move(y.x + 20, y.y + 20, { steps: 12 })
  await page.mouse.up()
  await expect(first).toHaveText('2號 測試02')
  await expect(second).toHaveText('1號 測試01')
})

test('鍵盤選放、方向鍵移格、取消選取與分頁鍵盤', async ({ page }) => {
  await enter(page)
  const root = await openEditor(page)
  const candidate = item(root, '3號 測試03')
  await candidate.focus()
  await page.keyboard.press('Space')
  await expect(candidate).toHaveAttribute('aria-pressed', 'true')
  await position(root, 1, 0).focus()
  await page.keyboard.press('ArrowRight')
  await expect(position(root, 1, 1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(position(root, 1, 1)).toHaveText('3號 測試03')
  const students = root.getByRole('tab', { name: '學生' })
  await students.focus()
  await page.keyboard.press('End')
  const objects = root.getByRole('tab', { name: '物件', exact: true })
  await expect(objects).toBeFocused()
  await item(root, '窗戶').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(item(root, '窗戶')).toHaveAttribute('aria-pressed', 'false')
  await expect(root).toBeVisible()
})

test('390 點選放置、物件覆蓋、學生視角座標和格框橫捲', async ({ page }) => {
  await enter(page, { width: 390 })
  const root = await openEditor(page)
  await button(root, '展開').click()
  await search(root).fill('03')
  await item(root, '3號 測試03').click()
  await position(root, 0, 2).click()
  await expect(position(root, 0, 2)).toHaveText('門')
  await position(root, 1, 0).click()
  await expect(position(root, 1, 0)).toHaveText('3號 測試03')
  await root.getByRole('tab', { name: '物件', exact: true }).click()
  await item(root, '窗戶').click()
  await position(root, 0, 2).click()
  await expect(position(root, 0, 2)).toHaveText('窗戶')
  await expect(root.getByRole('button', { name: '移除座位格物件 窗戶' })).toBeHidden()
  await viewDirection(root).click()
  await expect(root.locator('[data-seating-position]').first()).toHaveAttribute('data-seating-position', '5_7')
  await item(root, '門').click()
  await position(root, 5, 7).click()
  await expect(position(root, 5, 7)).toHaveText('門')
  const cols = root.getByLabel('列數（1 到 12）')
  for (const value of ['9', '12']) {
    await cols.fill(value)
    await cols.press('Enter')
    await expect.poll(() => root.locator('[data-seating-position]').count()).toBe(6 * Number(value))
    const scroll = await root.locator('[data-seating-scroll]').evaluate(node => {
      node.scrollLeft = node.scrollWidth
      return { inner: node.scrollWidth - node.clientWidth, atEnd: node.scrollLeft, outer: document.documentElement.scrollWidth }
    })
    expect(scroll.inner).toBeGreaterThan(0)
    expect(scroll.atEnd).toBe(scroll.inner)
    expect(scroll.outer).toBe(390)
  }
})

test('尺寸驗證、選圖示，清空保留目錄且移除自訂物件清掉各格', async ({ page }) => {
  await enter(page)
  const root = await openEditor(page)
  for (const field of ['行數（1 到 12）', '列數（1 到 12）']) {
    const input = root.getByLabel(field)
    for (const value of ['', '1.5', '13']) {
      await input.fill(value)
      await input.press('Enter')
      await expect(root.getByRole('alert')).toHaveText('行數與列數請輸入 1 到 12 的整數')
    }
    for (const value of ['1', '12']) {
      await input.fill(value)
      await input.press('Enter')
      await expect(input).toHaveValue(value)
    }
  }
  await root.getByRole('tab', { name: '物件', exact: true }).click()
  await button(root, '新增物件').click()
  await button(root, '新增').click()
  await expect(root.getByRole('alert')).toHaveText('請輸入物件名稱')
  await root.getByLabel('物件名稱').fill('測試物件一')
  await button(root, '選圖示').click()
  const picker = page.getByRole('alertdialog', { name: '選圖示' })
  await button(picker, '書櫃').click()
  await button(root, '新增').click()
  const custom = item(root, '測試物件一')
  for (const col of [0, 1]) {
    await custom.click()
    await position(root, 2, col).click()
    await expect(position(root, 2, col)).toHaveText('測試物件一')
  }
  await position(root, 2, 0).click()
  const remove = root.getByRole('toolbar', { name: '已選物件' }).getByRole('button', { name: '移除座位格物件 測試物件一' })
  expect(await remove.boundingBox()).toMatchObject({ height: 28 })
  await expect(position(root, 2, 0).locator('..').getByRole('button', { name: '移除座位格物件 測試物件一' })).toHaveCount(0)
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(false)
  const hitArea = await remove.evaluate(controlHitArea)
  expect(hitArea.width).toBeGreaterThanOrEqual(44)
  // 基準可點範圍（12/8 晚修訂）：延伸區止於 1180 的 40px 工具列外框。
  expect(hitArea.height).toBe(40)
  const { x, y, width } = await remove.boundingBox()
  await page.mouse.click(x + width / 2, y - 4)
  await expect(position(root, 2, 0)).toHaveText('空位')
  await expect(position(root, 2, 1)).toHaveText('測試物件一')
  await button(root, '清空').click()
  await expect(custom).toBeVisible()
  for (const col of [0, 1]) {
    await custom.click()
    await position(root, 2, col).click()
  }
  const removeCustom = root.getByRole('button', { name: '移除自訂物件 測試物件一' })
  const customBox = await custom.boundingBox()
  const removeBox = await removeCustom.boundingBox()
  const gap = removeBox.x - customBox.x - customBox.width
  expect(gap).toBe(8)
  // 基準可點範圍（12/8 晚修訂）：移除鈕只取相鄰間距靠自己的一半。
  const sharedY = removeBox.y + removeBox.height / 2
  await page.mouse.click(removeBox.x - gap / 2 - 1, sharedY)
  await expect(custom).toBeVisible()
  await page.mouse.click(removeBox.x - gap / 2 + 1, sharedY)
  await expect(custom).toHaveCount(0)
  await expect(position(root, 2, 0)).toHaveText('空位')
  await expect(position(root, 2, 1)).toHaveText('空位')
})

async function clickCenter(page, locator) {
  const box = await locator.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

for (const [width, height] of [[1920, 1080], [1180, 820]]) {
  test(`${width} 座位物件移除限於浮動工具列，中央確實能移除`, async ({ page }) => {
    await enter(page, { width, height })
    const root = await openEditor(page)
    const door = position(root, 0, 2)
    const toolbar = root.getByRole('toolbar', { name: '已選物件' })
    const remove = toolbar.getByRole('button', { name: '移除座位格物件 門' })
    await door.click()
    await expect(toolbar).toBeVisible()
    await expect(toolbar).toHaveCSS('height', width === 1180 ? '40px' : '44px')
    if (width === 1180 && process.env.PPT_P4_SCREENSHOTS) {
      await page.screenshot({ path: process.env.PPT_P4_SCREENSHOTS + '/座位表-1180-已選物件.png' })
    }
    const tool = await toolbar.boundingBox()
    const box = await remove.boundingBox()
    await page.mouse.click(box.x + box.width / 2, tool.y + tool.height + 1)
    await expect(door).toHaveText('門')
    await expect(toolbar).toBeVisible()
    // 現行版位在工具列底緣與首排座位之間留白，另點座位格內的第一個像素。
    const neighbor = position(root, 0, 3)
    const seat = await neighbor.boundingBox()
    await page.mouse.click(seat.x + seat.width / 2, seat.y + 1)
    await expect(door).toHaveText('門')
    await expect(toolbar).toHaveCount(0)
    await door.click()
    await clickCenter(page, remove)
    await expect(door).toHaveText('空位')
  })

  test(`${width} 自訂物件卡右上外側不移除，中央確實能移除`, async ({ page }) => {
    const value = { ...baseValue, custom_objects: [
      { id: 'obj_book', label: '測試書櫃', icon: '📚' },
      { id: 'obj_box', label: '測試收納箱', icon: '📦' },
    ] }
    await enter(page, { width, height, value })
    const root = await openEditor(page)
    await root.getByRole('tab', { name: '物件', exact: true }).click()
    const first = root.getByRole('button', { name: '移除自訂物件 測試書櫃' })
    const second = root.getByRole('button', { name: '移除自訂物件 測試收納箱' })
    await second.scrollIntoViewIfNeeded()
    await expect(first).toBeInViewport()
    await expect(second).toBeInViewport()
    if (width === 1920 && process.env.PPT_P4_SCREENSHOTS) {
      await page.screenshot({ path: process.env.PPT_P4_SCREENSHOTS + '/座位表-1920-兩個自訂物件.png' })
    }
    const card = await first.locator('..').boundingBox()
    const remove = await first.boundingBox()
    await page.mouse.click(remove.x + remove.width / 2, card.y - 1)
    await expect(first).toBeVisible()
    await page.mouse.click(card.x + card.width + 1, remove.y + remove.height / 2)
    await expect(first).toBeVisible()
    await clickCenter(page, first)
    await expect(first).toHaveCount(0)
    await expect(second).toBeVisible()
  })

  test(`${width} 清空上下外側不清座位，中央確實能清空`, async ({ page }) => {
    await enter(page, { width, height })
    const root = await openEditor(page)
    const clear = button(root, '清空')
    const box = await clear.boundingBox()
    const seat = position(root, 0, 0)
    const door = position(root, 0, 2)
    for (const y of [box.y - 1, box.y + box.height + 1]) {
      await page.mouse.click(box.x + box.width / 2, y)
      await expect(seat).toHaveText('1號 測試01')
      await expect(door).toHaveText('門')
    }
    await clickCenter(page, clear)
    await expect(seat).toHaveText('空位')
    await expect(door).toHaveText('空位')
  })
}

for (const [width, height] of [[1920, 1080], [1180, 820]]) {
  test(`${width} 長名稱自訂物件點名稱右上不會移除物件`, async ({ page }) => {
    const value = { ...baseValue, custom_objects: [{ id: 'obj_long', label: '自訂長名稱物件測試', icon: '📚' }] }
    await enter(page, { width, height, value })
    const root = await openEditor(page)
    await root.getByRole('tab', { name: '物件', exact: true }).click()
    const remove = root.getByRole('button', { name: '移除自訂物件 自訂長名稱物件測試' })
    await remove.scrollIntoViewIfNeeded()
    const card = await remove.locator('..').boundingBox()
    const name = await remove.locator('..').locator('.ppt-seating__source > span:last-child').boundingBox()
    const box = await remove.boundingBox()
    const x = Math.min(name.x + name.width - 2, box.x + box.width / 2)
    // 先確認這一點真的落在名稱文字上、也在刪除鈕本體下方，避免測試空過。
    expect(x).toBeGreaterThan(name.x)
    expect(name.y + 1).toBeGreaterThan(box.y + box.height)
    expect(name.y + 1).toBeLessThan(card.y + card.height)
    await page.mouse.click(x, name.y + 1)
    await expect(remove).toBeVisible()
    await clickCenter(page, remove)
    await expect(remove).toHaveCount(0)
  })
}

test('已知版本更動只有取消與重新載入，重新載入後使用新版落盤', async ({ page, context }) => {
  await enter(page)
  const root = await openEditor(page)
  await item(root, '3號 測試03').click()
  await position(root, 1, 0).click()
  const other = await context.newPage()
  await other.goto('./')
  await other.waitForFunction(() => Boolean(window.__pptTest?.board))
  await other.evaluate(({ scope, rows }) => window.__pptTest.board.loadConfirmed({ scope, rows }), {
    scope: DEMO_SCOPE,
    rows: [seatingRow({ ...baseValue, view: 'student' }, 2)],
  })
  for (const choice of ['取消', '重新載入']) {
    await close(root).click()
    const conflict = page.getByRole('alertdialog', { name: '座位表剛被另一台裝置改過' })
    await expect(conflict.getByRole('button')).toHaveText(['取消', '重新載入'])
    expect((await inspect(page)).queue).toHaveLength(0)
    await button(conflict, choice).click()
    await expect(close(root)).toBeFocused()
    await expect(position(root, 1, 0)).toHaveText(choice === '取消' ? '3號 測試03' : '空位')
  }
  await item(root, '3號 測試03').click()
  await position(root, 1, 0).click()
  await close(root).click()
  await expect(root).toHaveCount(0)
  expect((await inspect(page)).queue).toMatchObject([{
    type: 'seating.save', expect: { rev: 2 },
    payload: { view: 'student', seats: { ...baseValue.seats, '1_0': studentIdOf(3) } },
  }])
})

test('未建成可看與切換視角，寫入停用且關閉零待送', async ({ page }) => {
  await enter(page)
  await page.evaluate(scope => window.__pptTest.studentMode.setClassState({ notCreated: true }, scope), DEMO_SCOPE)
  const root = await openEditor(page)
  await expect(root.getByText('這個班沒有建成，不能再記', { exact: true })).toHaveCount(1)
  await expect(button(root, '清空')).toBeDisabled()
  await expect(root.getByLabel('行數（1 到 12）')).toBeDisabled()
  await expect(item(root, '3號 測試03')).toBeDisabled()
  await search(root).fill('03')
  await viewDirection(root).click()
  await expect(root.locator('[data-seating-position]').first()).toHaveAttribute('data-seating-position', '5_7')
  await root.getByRole('tab', { name: '物件', exact: true }).click()
  await expect(button(root, '新增物件')).toBeDisabled()
  await expect(button(root, '匯出')).toBeEnabled()
  await expect(button(root, '列印')).toBeEnabled()
  await close(root).click()
  await expect(root).toHaveCount(0)
  expect((await inspect(page)).queue).toEqual([])
})

test('PIN 已鎖可排座，離班關閉編輯器及巢狀小框而不送出', async ({ page }) => {
  await enter(page, { demo: true })
  await saveTestPin(page)
  await button(page, '已解鎖').click()
  const root = await openEditor(page)
  await root.getByRole('tab', { name: '物件', exact: true }).click()
  await button(root, '新增物件').click()
  await button(root, '選圖示').click()
  const child = page.getByRole('alertdialog', { name: '選圖示' })
  await expect(child).toBeVisible()
  await page.evaluate(() => window.__pptTest.studentMode.selectClass(null))
  await expect(child).toHaveCount(0)
  await expect(root).toHaveCount(0)
  expect((await inspect(page)).queue).toEqual([])
})

async function controlledServer(context, { reject = false, missing = false, value = baseValue, students = [] } = {}) {
  const origin = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(origin.hostname).toBe('127.0.0.1')
  const requests = []
  const time = new Date().toISOString()
  let row = missing ? null : seatingRow(value)
  let classSeq = 1
  let reads = 0
  let resume
  const blocked = new Promise(resolve => { resume = resolve })
  const attach = target => target.route(origin.origin + '/api/v2/**', async route => {
    const { pathname } = new URL(route.request().url())
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: time, ...json } })
    if (pathname.endsWith('/read/classes')) return send({ classes: [] })
    if (pathname.endsWith('/read/state') || pathname.endsWith('/read/changes')) {
      reads++
      const full = pathname.endsWith('/state')
      return send({
        class_id: key.class_id, class_seq: classSeq, rows: [...DEMO_ROWS, ...students, ...(row ? [row] : [])],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { operations: { items: [], next: null }, transactions: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, operations: [], transactions: [] }),
      })
    }
    if (!pathname.endsWith('/ops')) return route.abort()
    requests.push(...body.ops)
    await blocked
    const receipts = body.ops.map(op => {
      const prev = row
      const overlap = Object.keys(op.payload.seats).some(position => Object.hasOwn(op.payload.objects, position))
      const stale = op.expect?.rev !== (prev?.rev ?? 0)
      const rejected = reject || stale || overlap
      const noop = !rejected && JSON.stringify(prev?.value) === JSON.stringify(op.payload)
      const changes = []
      if (reject) {
        row = seatingRow({ ...baseValue, view: 'student' }, 2)
        classSeq++
      } else if (!noop && !rejected) {
        row = seatingRow(op.payload, (prev?.rev ?? 0) + 1)
        changes.push({ ...row, prev_rev: prev?.rev ?? 0, prev_value: prev?.value ?? null, last_op_id: op.op_id })
        classSeq++
      }
      return {
        op_id: op.op_id, status: rejected ? 'rejected' : 'committed', replayed: false,
        code: reject || stale ? 'STALE_STATE' : overlap ? 'INVALID_PAYLOAD' : noop ? 'NOOP' : 'OK',
        ...(stale && { current: prev }),
        changes, class_seq: rejected ? null : classSeq,
        warning: null, warnings: [], committed_at: rejected ? null : time,
        result: { noop, transactions: [], effects_added: [], effects_reversed: [] },
      }
    })
    return send({ receipts, class_seq: classSeq })
  })
  await attach(context)
  return { attach, requests, reads: () => reads, resume }
}

function recordSeatingSaves(page) {
  const requests = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v2/ops'
      && request.postDataJSON()?.ops.some(op => op.type === 'seating.save')) requests.push(request)
  })
  return requests
}

async function expectNoSeatingSave(page, requests) {
  // 關窗後存檔若已入列，等送出器把它送到觀測點再斷言請求數。
  const { queue } = await inspect(page)
  if (queue.some(op => op.type === 'seating.save')) await expect.poll(() => requests.length).toBeGreaterThan(0)
  expect(requests).toHaveLength(0)
  const topbar = page.locator('.ppt-work-topbar')
  await expect(topbar.getByRole('button', { name: '已同步' })).toBeVisible()
  await expect(topbar.getByRole('button', { name: /待送|要處理/ })).toHaveCount(0)
}

test('1920×1080 未改座位表直接關閉，零存檔請求', async ({ page, context }) => {
  const server = await controlledServer(context)
  server.resume()
  const requests = recordSeatingSaves(page)
  await enter(page, { width: 1920, height: 1080, connected: true })
  await expect.poll(server.reads).toBeGreaterThan(0)
  const root = await openEditor(page)
  await close(root).click()
  await expect(root).toHaveCount(0)
  await expectNoSeatingSave(page, requests)
})

test('1920×1080 另一裝置存檔後，未編輯的裝置直接關閉並保留新版', async ({ browser, page, context, baseURL }) => {
  const server = await controlledServer(context)
  server.resume()
  const requests = recordSeatingSaves(page)
  const other = await browser.newContext({ baseURL })
  try {
    await enter(page, { width: 1920, height: 1080, connected: true })
    await expect.poll(server.reads).toBeGreaterThan(0)
    const first = await openEditor(page)
    await server.attach(other)
    const secondPage = await other.newPage()
    const readCount = server.reads()
    await enter(secondPage, { width: 1920, height: 1080, connected: true })
    await expect.poll(server.reads).toBeGreaterThan(readCount)
    const second = await openEditor(secondPage)
    const student = position(second, 0, 0)
    await expect(student).toHaveText('1號 測試01')
    await student.click({ position: { x: 20, y: 20 } })
    await expect(student).toHaveAttribute('aria-pressed', 'true')
    await position(second, 1, 0).click()
    await expect(position(second, 1, 0)).toHaveText('1號 測試01')
    const saved = secondPage.waitForResponse(response => response.url().endsWith('/api/v2/ops')
      && response.request().postDataJSON()?.ops.some(op => op.type === 'seating.save'))
    await close(second).click()
    const payload = { ...baseValue, seats: { '0_1': studentIdOf(2), '1_0': studentIdOf(1) } }
    const { receipts } = await (await saved).json()
    expect(receipts).toMatchObject([{ status: 'committed', changes: [{ rev: 2, value: payload }] }])

    await expect(position(first, 1, 0)).toHaveText('空位')
    await close(first).click()
    await expect(page.getByRole('alertdialog', { name: '座位表剛被另一台裝置改過' })).toHaveCount(0)
    await expect(first).toHaveCount(0)
    await expectNoSeatingSave(page, requests)

    const { rows } = await secondPage.evaluate(async ({ origin, classId }) => {
      const response = await fetch(origin + '/api/v2/read/state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ class_id: classId }),
      })
      if (!response.ok) throw new Error('讀取座位表失敗')
      return response.json()
    }, { origin: process.env.PPT_BACKEND_ORIGIN, classId: key.class_id })
    expect(rows.find(row => row.entity === 'seating')).toMatchObject({ rev: 2, value: payload })
  } finally {
    await other.close()
  }
})

test('1920×1080 點擊放物件到保留座位，顯示讓出提示並存檔', async ({ page, context }) => {
  const id = studentIdOf(3)
  const row = DEMO_ROWS.find(row => row.entity === 'student' && row.key.student_id === id)
  const students = [{ ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'home_study' } }]
  const value = { ...baseValue, seats: { ...baseValue.seats, '1_0': id } }
  const server = await controlledServer(context, { value, students })
  await enter(page, { width: 1920, height: 1080, connected: true, value, students })
  await expect.poll(server.reads).toBeGreaterThan(0)
  const root = await openEditor(page)
  const target = position(root, 1, 0)
  await expect(target).toHaveText('空位')
  await clickCenter(page, root.getByRole('tab', { name: '物件', exact: true }))
  await clickCenter(page, item(root, '門'))
  await clickCenter(page, target)
  await expect(target).toHaveText('門')
  await expect(root.getByRole('status').filter({ hasText: '保留座位' })).toHaveText('3號 測試03的保留座位已讓出')
  await clickCenter(page, close(root))
  await expect(root).toHaveCount(0)
  await expect.poll(() => server.requests.length).toBe(1)
  const payload = { ...value, seats: baseValue.seats, objects: { ...value.objects, '1_0': 'door' } }
  expect(server.requests[0].payload).toEqual(payload)
  server.resume()
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
  const { attention, rows } = await inspect(page)
  expect(attention).toEqual([])
  expect(rows.find(row => row.entity === 'seating')).toMatchObject({ rev: 2, value: payload })
})

test('舊座位表存檔前顯示同格提示，送出時保留學生', async ({ page, context }) => {
  const value = { ...baseValue, objects: { ...baseValue.objects, '0_0': 'chair', '0_1': 'window' } }
  const server = await controlledServer(context, { value })
  await enter(page, { connected: true, value })
  await expect.poll(server.reads).toBeGreaterThan(0)
  const root = await openEditor(page)
  await expect(root.getByRole('status').filter({ hasText: '存檔時會移除' }))
    .toHaveText('存檔時會移除與學生同格的物件：椅子、窗戶')
  expect(server.requests).toHaveLength(0)
  await close(root).click()
  await expect(root).toHaveCount(0)
  await expect.poll(() => server.requests.length).toBe(1)
  expect(server.requests[0].payload).toEqual(baseValue)
  server.resume()
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
  const { attention, rows } = await inspect(page)
  expect(attention).toEqual([])
  expect(rows.find(row => row.entity === 'seating')).toMatchObject({ rev: 2, value: baseValue })
})

test('復原編輯回到已存內容，關閉後保留確認版且不入列', async ({ page, context }) => {
  const server = await controlledServer(context)
  await enter(page, { connected: true })
  await expect.poll(server.reads).toBeGreaterThan(0)
  const root = await openEditor(page)
  await viewDirection(root).click()
  await expect(root.locator('[data-seating-position]').first()).toHaveAttribute('data-seating-position', '5_7')
  await viewDirection(root).click()
  await close(root).click()
  await expect(root).toHaveCount(0)
  const { summary, queue, attention, rows } = await inspect(page)
  expect(summary.q).toBe(0)
  expect(queue).toHaveLength(0)
  expect(attention).toEqual([])
  expect(rows.find(row => row.entity === 'seating')).toMatchObject({ value: baseValue, rev: 1 })
  expect(server.requests).toHaveLength(0)
})

for (const [name, options] of [
  ['確定缺列且有修改時送零版，成立後建立確認列', { missing: true }],
  ['先入列並顯示預估，晚到版本拒收撤預估、重讀、需要處理且不補送', { reject: true }],
]) {
  test(name, async ({ page, context }) => {
    const server = await controlledServer(context, options)
    await enter(page, { connected: true, value: options.missing ? null : baseValue })
    await expect.poll(server.reads).toBeGreaterThan(0)
    const root = await openEditor(page)
    if (options.missing) await viewDirection(root).click()
    else if (options.reject) {
      await item(root, '3號 測試03').click()
      await position(root, 1, 0).click()
    }
    await close(root).click()
    await expect(root).toHaveCount(0)
    await expect.poll(() => server.requests.length).toBe(1)
    const payload = options.missing ? { ...baseValue, view: 'student', seats: {}, objects: {} } :
      { ...baseValue, seats: { ...baseValue.seats, '1_0': studentIdOf(3) } }
    expect(server.requests[0]).toMatchObject({
      type: 'seating.save', expect: { rev: options.missing ? 0 : 1 }, payload,
    })
    expect(Object.keys(server.requests[0].payload).sort()).toEqual(Object.keys(baseValue).sort())
    expect((await inspect(page)).summary.q).toBe(1)
    const reads = server.reads()
    if (options.reject) {
      const predicted = await openEditor(page)
      await expect(position(predicted, 1, 0)).toHaveText('3號 測試03')
    }
    server.resume()
    await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
    if (options.reject) {
      await expect.poll(server.reads).toBeGreaterThan(reads)
      await expect.poll(async () => (await inspect(page)).attention.length).toBe(1)
      await expect.poll(async () => (await inspect(page)).rows.find(row => row.entity === 'seating')?.rev).toBe(2)
      const result = await inspect(page)
      expect(result.summary.issues).toBe(1)
      expect(result.attention[0]).toMatchObject({ code: 'STALE_STATE', operation: { op_id: server.requests[0].op_id } })
    } else {
      expect((await inspect(page)).rows.find(row => row.entity === 'seating')).toMatchObject({ value: payload, rev: 1 })
      expect((await inspect(page)).attention).toEqual([])
    }
    expect(server.requests).toHaveLength(1)
  })
}

async function mockPrint(page, blocked = false) {
  await page.evaluate(blocked => {
    const original = window.open.bind(window)
    window.open = (...args) => {
      if (blocked) return null
      const popup = original(...args)
      if (popup) {
        popup.print = () => { popup.document.body.dataset.printCalls = String(Number(popup.document.body.dataset.printCalls || 0) + 1) }
      }
      return popup
    }
  }, blocked)
}

test('真 Excel 下載及真列印視窗用草稿方向與文字，兩個入口都不入列', async ({ page }) => {
  const special = '=測試 <特字> & "引號"'
  await enter(page, { value: {
    ...baseValue, rows: 2, cols: 2, seats: { '0_0': studentIdOf(1) }, view: 'student',
    objects: { '1_1': 'custom-test' }, custom_objects: [{ id: 'custom-test', name: special, icon: '📚', color: '#dddddd' }],
  } })
  const root = await openEditor(page)
  const downloadWork = page.waitForEvent('download')
  await button(root, '匯出').click()
  const download = await downloadWork
  expect(download.suggestedFilename()).toBe('測試班_座位表.xlsx')
  const workbook = new ExcelJS.Workbook()
  const failure = await download.failure()
  if (failure === 'canceled' && process.env.PPT_WEALTH_BLOB_PROOF === '1') {
    test.info().annotations.push({ type: 'T112-SKIP', description: 'Chromium 寫檔取消，從同一下載事件的 Blob 讀回驗證。' })
    const data = await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], download.url())
    await workbook.xlsx.load(Buffer.from(data))
  } else {
    expect(failure).toBeNull()
    await workbook.xlsx.readFile(await download.path())
  }
  const sheet = workbook.getWorksheet('測試班 座位表')
  expect(sheet.getCell('A2').value).toBe(special)
  expect(sheet.getCell('B3').value).toBe('1號 測試01')
  expect(sheet.getCell('A4').value).toBe('講台')
  await mockPrint(page)
  for (const direction of ['student', 'teacher']) {
    const wait = page.waitForEvent('popup')
    await button(root, '列印').click()
    const popup = await wait
    await expect(popup.locator('body')).toHaveAttribute('data-print-calls', '1')
    await expect(popup.getByRole('heading', { name: '測試班 座位表' })).toBeVisible()
    await expect(popup.locator('td')).toHaveCount(4)
    await expect(popup.locator('td').first()).toHaveText(direction === 'student' ? special : '1號 測試01')
    await expect(popup.getByText('講台')).toBeVisible()
    await popup.close()
    await viewDirection(root).click()
  }
  expect((await inspect(page)).queue).toEqual([])
})

test('開窗受阻只顯示列印異常，保留可操作草稿', async ({ page }) => {
  await enter(page)
  const root = await openEditor(page)
  await mockPrint(page, true)
  await button(root, '列印').click()
  await expect(root.getByRole('alert')).toHaveText('無法開啟列印視窗')
  await item(root, '3號 測試03').click()
  await position(root, 1, 0).click()
  await expect(position(root, 1, 0)).toHaveText('3號 測試03')
  expect((await inspect(page)).queue).toHaveLength(0)
})

test('一般示範班進場可排座，關閉後重開保留本機待送預估', async ({ page }) => {
  await enter(page, { demo: true })
  const root = await openEditor(page)
  const waiting = root.getByRole('tab', { name: '學生' }).getByTitle('還沒入座', { exact: true })
  await expect(waiting).toBeVisible()
  await expect(waiting).toHaveText('7')
  await expect(root.locator('[data-seating-position]').filter({ hasText: '測試01' })).toHaveCount(1)
  await button(root, '清空').click()
  await item(root, '1號 測試01').click()
  await position(root, 5, 7).click()
  await close(root).click()
  await expect(root).toHaveCount(0)
  const operation = (await inspect(page)).queue[0]
  expect(operation).toMatchObject({ type: 'seating.save', expect: { rev: 1 } })
  await page.reload()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  const reopened = await openEditor(page)
  await expect(position(reopened, 5, 7)).toHaveText('1號 測試01')
  expect((await inspect(page)).queue.map(op => op.op_id)).toEqual([operation.op_id])
})

for (const width of [1180, 390]) {
  test(`${width} 工具列、面板與格區尺寸及封閉文字`, async ({ page }) => {
    await enter(page, { width })
    const root = await openEditor(page)
    if (width === 390) await button(root, '展開').click()
    const size = await position(root, 0, 0).locator('..').boundingBox()
    expect(size).toMatchObject({ width: 84, height: 84 })
    const measurements = await root.evaluate(node => ({
      wide: document.documentElement.scrollWidth,
      placeholders: [...node.querySelectorAll('[placeholder]')].map(input => input.placeholder),
    }))
    expect(measurements).toEqual({ wide: width, placeholders: ['搜尋'] })
    expect(await root.locator('button, input').evaluateAll(undersizedControls)).toEqual([])
    const texts = await root.innerText()
    expect(texts).not.toMatch(/拖曳|不寫姓名|關閉並存檔|已儲存|待送|Excel|已定：/)
    await expect(search(root)).toBeVisible()
  })
}

test('入列落盤失敗保留原草稿，重試與連按關閉只寫一筆', async ({ page }) => {
  await enter(page)
  const root = await openEditor(page)
  await item(root, '3號 測試03').click()
  await position(root, 1, 0).click()
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'queuedOps') {
        IDBObjectStore.prototype.add = original
        throw new DOMException('測試寫入故障', 'QuotaExceededError')
      }
      return original.apply(this, args)
    }
  })
  await close(root).click()
  await expect(root.getByRole('alert')).toHaveText('座位表還沒存，請再試一次')
  await expect(position(root, 1, 0)).toHaveText('3號 測試03')
  expect((await inspect(page)).queue).toEqual([])
  await close(root).evaluate(control => { control.click(); control.click() })
  await page.keyboard.press('Escape')
  await expect(root).toHaveCount(0)
  expect((await inspect(page)).queue).toHaveLength(1)
})

test('斷線入列後重載，重連續送同一筆操作', async ({ page, context }) => {
  const server = await controlledServer(context)
  await enter(page, { connected: true })
  await expect.poll(server.reads).toBeGreaterThan(0)
  await context.setOffline(true)
  const root = await openEditor(page)
  await item(root, '3號 測試03').click()
  await position(root, 1, 0).click()
  await close(root).click()
  await expect(root).toHaveCount(0)
  const [operation] = (await inspect(page)).queue
  expect(operation).toMatchObject({ type: 'seating.save', expect: { rev: 1 } })
  await context.setOffline(false)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect.poll(() => server.requests.length).toBeGreaterThan(0)
  expect(new Set(server.requests.map(op => op.op_id))).toEqual(new Set([operation.op_id]))
  expect(server.requests[0].payload).toEqual(operation.payload)
  server.resume()
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
})

test('只有讀取有缺口時出現讀取失敗，沒有未確認的零版存檔', async ({ page }) => {
  await enter(page)
  await page.evaluate(() => window.__pptTest.board.loadConfirmed({
    rows: [], class_seq: 1,
  }))
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, ...args) {
      if (Array.isArray(stores) && stores.includes('confirmedRows') && stores.includes('queuedOps')
        && stores.includes('classState')) {
        IDBDatabase.prototype.transaction = original
        throw new DOMException('測試讀取故障', 'InvalidStateError')
      }
      return original.call(this, stores, ...args)
    }
  })
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="seating"]:visible').click()
  const root = editor(page)
  await expect(root.getByRole('alert')).toHaveText('座位表讀取失敗，請再開一次')
  await close(root).click()
  await expect(root).toHaveCount(0)
  expect((await inspect(page)).queue).toEqual([])
})
