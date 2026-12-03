import process from 'node:process'
import { expect, test } from '@playwright/test'
import { DEMO_ROWS } from '../src/revamp/testing/demo/demo-class.js'
import { button, clickCommentEntry, commentRow, dialogOf, enter, expand, inspect, open, shot } from './comments-fixture.js'
import { pinHeader, pinPrompt, saveTestPin, typeTestPin } from './pin-fixture.js'
import { active, archived, back, boot, cardButton, intercept, loginButton, otherClass, password,
  response, secondTeacher, secondToken, signIn, storage, teacher, token } from './teacher-entry-fixture.js'

const classRow = DEMO_ROWS.find(row => row.entity === 'class')
const type = 'comment_quick_tags.save'
const subject = '綜合活動'
const first = '熱心助人'
const labels = root => root.locator('.ppt-comments__tags')
const chips = root => labels(root).locator('.ppt-comments__chips button')
const input = root => labels(root).getByLabel('新標籤')
const dialog = page => page.getByRole('alertdialog')

async function measure(page, root, name) {
  const result = await page.locator('.ppt-app').evaluate(app => {
    const nodes = [...(app.getRootNode().querySelectorAll('.ppt-comments__tags, [role="alertdialog"]'))]
      .filter(node => node.getClientRects().length)
    const controls = nodes.flatMap(node => [...node.querySelectorAll('button,select,input')])
    const rects = controls.map(control => control.getBoundingClientRect())
    const containers = [document.documentElement, ...document.querySelectorAll('[role="dialog"], [data-comments-scroll], [role="alertdialog"]')]
    return { width: Math.min(...rects.map(rect => rect.width)), height: Math.min(...rects.map(rect => rect.height)),
      font: Math.min(...controls.map(control => Number.parseFloat(getComputedStyle(control).fontSize))),
      overflow: Math.max(...containers.map(node => node.scrollWidth - node.clientWidth)) }
  })
  expect(result.width).toBeGreaterThanOrEqual(44)
  expect(result.height).toBeGreaterThanOrEqual(44)
  expect(result.font).toBeGreaterThanOrEqual(12)
  expect(result.overflow).toBe(0)
  console.info('快速標籤控制量測', JSON.stringify({ name, viewport: page.viewportSize().width, ...result }))
  await shot(page, root, name)
}

async function fixture(page, width, { known = true, offline = false, rows = [] } = {}) {
  const observation = await enter(page, { width, connected: true })
  const api = new URL(process.env.PPT_BACKEND_ORIGIN)
  const web = new URL(page.url())
  expect(api.hostname).toBe('127.0.0.1')
  expect(web.hostname).toBe('127.0.0.1')
  const stored = new Map(rows.map(row => [row.subject, row]))
  const writes = []
  let reads = 0
  let seq = 2
  let failure
  await page.context().route(api.origin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const server_time = '2026-12-01T00:00:00Z'
    if (path.endsWith('/auth/pin')) {
      const { hash, salt, iterations } = route.request().postDataJSON()
      return route.fulfill({ json: { pin: { status: 'set', hash, salt, iterations } } })
    }
    if (path.endsWith('/read/classes')) {
      reads++
      if (offline) return route.abort()
      return route.fulfill({ json: { classes: [
        { class_id: classRow.key.class_id, value: classRow.value, rev: classRow.rev, class_seq: seq, last_export_at: null },
      ], server_time, ...(known && { comment_quick_tags: [...stored.values()] }) } })
    }
    if (!path.endsWith('/ops')) return route.fallback()
    const { ops } = route.request().postDataJSON()
    if (ops.every(op => op.type !== type)) return route.fallback()
    if (offline) return route.abort()
    const receipts = ops.map(op => {
      writes.push(op)
      const { subject, tags } = op.payload
      const row = stored.get(subject)
      const prev_rev = row?.rev ?? 0
      const next = { subject, tags, rev: prev_rev + 1, last_op_id: op.op_id }
      const receipt = { op_id: op.op_id, replayed: false, status: 'committed', code: 'OK', warnings: [],
        changes: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: ++seq, committed_at: server_time }
      if (failure) {
        const code = failure
        failure = undefined
        return { ...receipt, status: 'rejected', code, class_seq: null, committed_at: null,
          current: { rev: prev_rev, last_op_id: row?.last_op_id, value: row?.tags ?? null } }
      }
      stored.set(subject, next)
      receipt.changes.push({ entity: 'comment_quick_tags', key: subject, prev_rev,
        prev_value: row?.tags ?? null, rev: next.rev, last_op_id: op.op_id, value: tags })
      return receipt
    })
    return route.fulfill({ json: { server_time, receipts, class_seq: seq } })
  })
  return { observation, stored, writes, reads: () => reads, reject: code => { failure = code },
    setOffline: value => { offline = value }, setKnown: value => { known = value } }
}

test('正式入口 PIN、綜合新增與首次刪除、還原、兩種取消及觀察紀錄', async ({ page }) => {
  const server = await fixture(page, 1180)
  await saveTestPin(page)
  await button(pinHeader(page), '已解鎖').click()
  await clickCommentEntry(page)
  await expect(pinPrompt(page)).toBeVisible()
  await expect(dialogOf(page)).toHaveCount(0)
  await typeTestPin(page)
  const root = dialogOf(page)
  await expand(root)
  const zone = labels(root)
  const field = root.getByLabel('觀察紀錄', { exact: true })
  await zone.getByLabel('科目').selectOption(subject, { timeout: 5000 })
  await expect(chips(root)).toHaveCount(12)
  await measure(page, root, '快速標籤-正常')
  await button(zone, first).click()
  await button(zone, '負責盡職').click()
  await expect(field).toHaveValue('熱心助人、負責盡職')
  await field.focus()
  await field.press('Tab')
  await expect.poll(() => server.observation.requests.find(op => op.type === 'comment.save')?.payload.observation)
    .toBe('熱心助人、負責盡職')
  await button(zone, '編輯').click()
  await button(zone, '刪除標籤 ' + first).click()
  await expect(button(dialog(page), '取消')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(zone, '刪除標籤 ' + first)).toBeFocused()
  await button(zone, '刪除標籤 ' + first).click()
  await button(dialog(page), '刪除').press('Space')
  await expect(chips(root)).toHaveCount(11)
  await expect(button(zone, '刪除標籤 ' + first)).toHaveCount(0)
  await button(zone, '還原預設標籤').click()
  await button(dialog(page), '取消').click()
  await expect(chips(root)).toHaveCount(11)
  await button(zone, '還原預設標籤').click()
  await button(dialog(page), '還原').press('Enter')
  await expect(chips(root)).toHaveCount(12)
  await input(root).fill('  測試新增  ')
  await input(root).dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(chips(root)).toHaveCount(12)
  await expect(input(root)).toHaveValue('  測試新增  ')
  await button(zone, '新增').click()
  await expect(chips(root)).toHaveCount(13)
  await input(root).fill('測試再加')
  await input(root).press('Enter')
  await expect(chips(root)).toHaveCount(14)
  await input(root).fill(' 測試新增 ')
  await input(root).press('Enter')
  await expect(input(root)).toHaveValue('')
  await input(root).fill('   ')
  await button(zone, '新增').click()
  await button(zone, '完成').click()
  await expect(field).toHaveValue('熱心助人、負責盡職')
  await expect.poll(() => server.writes.length).toBe(4)
  expect(server.writes.map(op => op.payload.tags?.length ?? null)).toEqual([11, null, 13, 14])
  expect(server.observation.requests.filter(op => op.type === 'comment.save')).toHaveLength(1)
})

test('離線已知可入列、拒收後撤回投影並保留原有待處理', async ({ page }) => {
  const server = await fixture(page, 1180)
  const root = await open(page)
  await expand(root)
  const zone = labels(root)
  const edit = button(zone, '編輯')
  await expect(edit).toBeEnabled()
  server.setOffline(true)
  await page.context().setOffline(true)
  await edit.click()
  await input(root).fill('測試離線')
  await input(root).press('Enter')
  await expect(button(zone, '刪除標籤 測試離線')).toBeVisible()
  await expect(zone.getByText('待送', { exact: true })).toBeVisible()
  await expect.poll(async () => (await inspect(page)).queue.some(op => op.type === type)).toBe(true)
  server.reject('STALE_STATE')
  server.setOffline(false)
  await page.context().setOffline(false)
  await expect(zone.getByText('標籤已更新，請重新確認')).toBeVisible()
  await expect(button(zone, '刪除標籤 測試離線')).toHaveCount(0)
})

test('390 尺寸、長標籤、讀取異常、確認焦點循環與截圖', async ({ page }) => {
  const custom = '測試常用標籤'
  const long = '測試長標籤'.repeat(50)
  const server = await fixture(page, 390, { known: false, rows: [
    { subject, tags: [custom], rev: 1, last_op_id: '31b69fbe-699d-4550-9e7f-b3565f611122' },
  ] })
  const root = await open(page)
  await expand(root)
  const zone = labels(root)
  await zone.getByLabel('科目').selectOption(subject, { timeout: 5000 })
  await expect(button(zone, '編輯')).toBeDisabled()
  await expect(zone.getByText('目前無法讀取快速標籤')).toBeVisible()
  await measure(page, root, '快速標籤-讀取異常')
  server.setKnown(true)
  await button(zone, '再試一次').click()
  await expect(chips(root)).toHaveText([custom])
  await measure(page, root, '快速標籤-正常')
  await button(zone, '編輯').click()
  await expect(input(root)).not.toHaveAttribute('placeholder')
  await measure(page, root, '快速標籤-編輯')
  for (const [trigger, confirm, name] of [['刪除標籤 ' + custom, '刪除', '刪除'], ['還原預設標籤', '還原', '還原']]) {
    await button(zone, trigger).click()
    await expect(button(dialog(page), '取消')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(dialog(page), confirm)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(button(dialog(page), '取消')).toBeFocused()
    await measure(page, dialog(page), '快速標籤-' + name)
    await page.keyboard.press('Escape')
    await expect(button(zone, trigger)).toBeFocused()
  }
  server.stored.set(subject, { subject, tags: [long], rev: 2, last_op_id: '31b69fbe-699d-4550-9e7f-b3565f611123' })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(chips(root)).toHaveText([long])
  await button(zone, '刪除標籤 ' + long).click()
  await measure(page, dialog(page), '快速標籤-長標籤確認')
  await page.keyboard.press('Escape')
  expect(server.writes).toEqual([])
})

test('綜合刪光、還原、輸入上限與本機寫入失敗', async ({ page }) => {
  const only = '測試唯一標籤'
  const server = await fixture(page, 1180, { rows: [
    { subject, tags: [only], rev: 1, last_op_id: '436d0883-bfd5-4aac-af55-27bf1ef6aef9' },
  ] })
  const root = await open(page)
  await expand(root)
  const zone = labels(root)
  await zone.getByLabel('科目').selectOption(subject)
  await button(zone, '編輯').click()
  await button(zone, '刪除標籤 ' + only).click()
  await button(dialog(page), '刪除').click()
  await expect(chips(root)).toHaveCount(0)
  await expect(button(zone, '完成')).toBeFocused()
  await expect.poll(() => server.stored.get(subject)?.tags).toEqual([])
  await button(zone, '還原預設標籤').click()
  await button(dialog(page), '還原').click()
  await expect(chips(root)).toHaveCount(12)
  await expect.poll(() => server.stored.get(subject)?.tags).toBeNull()
  await input(root).fill('測試長文字'.repeat(6500))
  await input(root).press('Enter')
  await expect(zone.getByText('標籤內容無法使用')).toBeVisible()
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, ...keys) {
      if (this.name === 'queuedOps' && value.type === 'comment_quick_tags.save') {
        IDBObjectStore.prototype.add = original
        throw new DOMException('測試寫入故障', 'QuotaExceededError')
      }
      return original.call(this, value, ...keys)
    }
  })
  await input(root).fill('測試保留的輸入')
  await button(zone, '新增').click()
  await expect(zone.getByText('沒有存進這台裝置')).toBeVisible()
  await expect(input(root)).toHaveValue('測試保留的輸入')
  expect(server.writes.map(op => op.payload.tags)).toEqual([[], null])
  await zone.getByLabel('科目').selectOption('數學')
  await expect(input(root)).toHaveValue('')
  await expect(chips(root)).toHaveCount(7)
})

test('開框後收到新版須重確認，鎖上時關閉兩層視窗', async ({ page }) => {
  const before = '測試開框時'
  const after = '測試他機新版'
  const server = await fixture(page, 1180, { rows: [
    { subject, tags: [before], rev: 1, last_op_id: '436d0883-bfd5-4aac-af55-27bf1ef6aef9' },
  ] })
  await saveTestPin(page)
  const root = await open(page)
  await expand(root)
  const zone = labels(root)
  await zone.getByLabel('科目').selectOption(subject)
  await button(zone, '編輯').click()
  await button(zone, '刪除標籤 ' + before).click()
  server.stored.set(subject, { subject, tags: [before, after], rev: 2, last_op_id: '436d0883-bfd5-4aac-af55-27bf1ef6aef8' })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(chips(root)).toHaveText([before, after])
  await button(dialog(page), '刪除').click()
  await expect(zone.getByText('標籤已更新，請重新確認')).toBeVisible()
  expect(server.writes).toEqual([])
  await button(zone, '還原預設標籤').click()
  const other = await page.context().newPage()
  try {
    await other.goto(page.url())
    await cardButton(other, '測試班').click()
    await expect(other.locator('[data-page="map"]')).toBeVisible()
    await other.evaluate(() => window.__pptTest.shell.navigate('work'))
    await button(pinHeader(other), '已解鎖').click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(root).toHaveCount(0)
  } finally {
    await other.close()
  }
})

test('示範可套用預設，兩個非評語頁籤無快標籤管理', async ({ page }) => {
  await enter(page, { width: 1180, demo: true })
  const root = await open(page)
  await expand(root)
  await expect(button(labels(root), '編輯')).toBeDisabled()
  const field = root.getByLabel('觀察紀錄', { exact: true })
  const original = await field.inputValue()
  await button(labels(root), first).click()
  await expect(field).toHaveValue([original, first].filter(Boolean).join('、'))
  for (const name of ['行為', '多元表現']) {
    await root.getByRole('tab', { name, exact: true }).click()
    await expect(root.getByRole('region', { name: '快速標籤', exact: true })).toHaveCount(0)
  }
})

test('選班、跨學期與全新工作階段讀回同帳號標籤，換老師不共用', async ({ browser, page }) => {
  const secondClass = { ...archived, value: { ...archived.value, status: 'active' } }
  const owned = [active, secondClass]
  const stored = new Map()
  const writes = []
  const setUp = context => intercept(context, async ({ route, path, auth, body }) => {
    const server_time = '2026-12-02T00:00:00.000Z'
    const send = async json => {
      await route.fulfill({ json: { server_time, ...json } })
      return true
    }
    if (path.endsWith('/auth/login')) {
      const account = Object.values(body).includes(secondTeacher.name) ? secondTeacher : teacher
      return send(response(account, account === teacher ? token : secondToken))
    }
    const classes = auth === secondToken ? [otherClass] : owned
    const row = stored.get(auth)
    if (path.endsWith('/read/classes')) return send({ classes, comment_quick_tags: row ? [row] : [] })
    if (/\/read\/(state|changes)$/.test(path)) {
      const item = classes.find(entry => entry.class_id === body.class_id)
      const rows = [{ ...classRow, key: { class_id: item.class_id }, value: item.value },
        ...DEMO_ROWS.filter(entry => entry.entity === 'student'), commentRow(1, {}, '113-1'),
        { entity: 'setting', key: { key: 'currentSemester' }, rev: 1, value: { value: '114-2' } }]
      const stream = path.endsWith('/state') ? { items: [], next: null } : []
      return send({ class_id: item.class_id, class_seq: 1, rows, legacy_effects: [], payroll: [], agent_batches: [],
        ...(path.endsWith('/changes') && { full: false, since_seq: body.since_seq }),
        transactions: stream, operations: stream })
    }
    if (path.endsWith('/ops')) {
      const receipts = body.ops.map(op => {
        writes.push(op)
        const next = { ...op.payload, rev: (row?.rev ?? 0) + 1, last_op_id: op.op_id }
        stored.set(auth, next)
        return { op_id: op.op_id, status: 'committed', replayed: false, code: 'OK', warnings: [],
          changes: [{ entity: 'comment_quick_tags', key: next.subject, value: next.tags, rev: next.rev,
            last_op_id: op.op_id, prev_value: row?.tags ?? null, prev_rev: row?.rev ?? 0 }],
          class_seq: next.rev + 1, committed_at: server_time,
          result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
      })
      return send({ receipts, class_seq: receipts.at(-1).class_seq })
    }
  }, { classes: owned })
  const inClass = async (tab, name) => {
    await cardButton(tab, name).click()
    await expect(tab.locator('.ppt-class-name')).toBeVisible()
    await tab.evaluate(() => window.__pptTest.shell.navigate('work'))
    const root = await open(tab)
    await expand(root)
    return root
  }
  const custom = '測試跨班標籤'
  await setUp(page.context())
  await boot(page)
  await signIn(page)
  let root = await inClass(page, active.value.alias)
  await button(labels(root), '編輯').click()
  await input(root).fill(custom)
  await input(root).press('Enter')
  await expect.poll(() => stored.get(token)?.tags?.at(-1)).toBe(custom)
  await page.keyboard.press('Escape')
  await expect(root).toHaveCount(0)
  await back(page).click()
  root = await inClass(page, secondClass.value.name)
  await expect(button(labels(root), custom)).toBeVisible()
  await root.getByRole('combobox', { name: '學期', exact: true }).selectOption('113-1')
  await expand(root)
  await expect(button(labels(root), custom)).toBeVisible()

  for (const account of [teacher, secondTeacher]) {
    const context = await browser.newContext({ viewport: { width: 1180, height: 820 } })
    try {
      await setUp(context)
      const tab = await context.newPage()
      await boot(tab)
      await tab.getByLabel('老師名稱', { exact: true }).fill(account.name)
      await password(tab).fill(account.name)
      await loginButton(tab).click()
      root = await inClass(tab, account === teacher ? active.value.alias : otherClass.value.name)
      await expect(button(labels(root), custom)).toHaveCount(account === teacher ? 1 : 0)
      if (account === teacher) {
        const key = [teacher.id, 'commentQuickTags']
        expect(await storage(tab, 'accountSettings', 'get', key)).toBeDefined()
        const origin = new URL(tab.url()).origin
        const cdp = await context.newCDPSession(tab)
        await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
        await boot(tab)
        await expect(loginButton(tab)).toBeVisible()
        expect(await storage(tab, 'accountSettings', 'get', key)).toBeUndefined()
        expect(await storage(tab, 'queuedOps', 'getAll')).toEqual([])
        await signIn(tab)
        root = await inClass(tab, active.value.alias)
        await expect(button(labels(root), custom)).toBeVisible()
      }
    } finally {
      await context.close()
    }
  }
  expect(writes).toHaveLength(1)
})
