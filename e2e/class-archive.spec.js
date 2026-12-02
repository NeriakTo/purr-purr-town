import { expect, test } from '@playwright/test'
import { active, archived, back, boot, button, cardButton, intercept, now, origins, photo, readLogin, signIn, storage } from './teacher-entry-fixture.js'

const card = (page, name) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
const command = (page, name) => page.getByRole('menuitem', { name, exact: true })
const queue = page => storage(page, 'queuedOps', 'getAll')

for (const width of [1180, 820, 390]) {
  test(`${width} 選班冷啟各切換一次，保留在途標記及回焦`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 })
    let item = { ...active, rev: 8, class_seq: 8 }
    let release
    const requests = await intercept(context, async ({ route, path, body }) => {
      if (path.endsWith('/classes')) {
        await route.fulfill({ json: { classes: [archived, item] } })
        return true
      }
      if (/\/read\/(state|changes)$/.test(path) && body.class_id === item.class_id) {
        await route.fulfill({ json: {
          class_seq: item.class_seq, rows: [{ entity: 'class', rev: item.rev, key: { class_id: item.class_id }, value: item.value }],
          legacy_effects: [], payroll: [], agent_batches: [],
          ...(path.endsWith('/state') ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
            : { full: false, transactions: [], operations: [] }),
        } })
        return true
      }
      if (!path.endsWith('/ops')) return false
      const [op] = body.ops
      const previous = item
      await new Promise(resolve => { release = resolve })
      item = { ...previous, rev: previous.rev + 1, class_seq: previous.class_seq + 1,
        value: { ...previous.value, status: op.payload.status } }
      await route.fulfill({ json: { class_seq: item.class_seq, server_time: new Date().toISOString(),
        receipts: [{ op_id: op.op_id, status: 'committed', code: 'OK', class_seq: item.class_seq,
          committed_at: new Date().toISOString(), replayed: false,
          result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
          changes: [{ entity: 'class', key: { class_id: item.class_id }, prev_rev: previous.rev, rev: item.rev,
            value: { status: item.value.status } }], warnings: [],
        }],
      } })
      return true
    })
    await boot(page)
    await signIn(page)
    const target = card(page, active.value.alias)
    const opener = target.getByRole('button', { name: /^更多/ })
    await opener.focus()
    const login = await readLogin(page)
    const accountSettings = await storage(page, 'accountSettings', 'getAll')
    await page.keyboard.press('Enter')
    await expect(command(page, '封存這個班')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    await page.keyboard.press('Space')
    await page.keyboard.press('Tab')
    await expect(command(page, '封存這個班')).toHaveCount(0)
    await opener.click()
    await command(page, '封存這個班').press('Enter')
    await expect(opener).toBeFocused()
    await expect(target).toContainText(/封存(待送|送出中)/)
    await expect(target.getByText('已封存', { exact: true })).toHaveCount(0)
    await expect.poll(() => Boolean(release)).toBe(true)
    const [operation] = await queue(page)
    expect(operation).toMatchObject({ expect: { rev: 8 }, payload: { status: 'archived' } })
    expect(requests.filter(request => request.path.endsWith('/ops')).map(request => request.body)).toEqual([
      expect.objectContaining({ class_id: item.class_id, ops: [expect.objectContaining({ op_id: operation.op_id,
        payload: { status: 'archived' }, expect: { rev: 8 } })] }),
    ])
    await photo(page, `封存送出中-${width}`)
    release()
    release = null
    await expect(target.getByText('已封存', { exact: true })).toBeVisible()
    await expect(opener).toBeFocused()
    await opener.click()
    await command(page, '取消封存').click()
    await expect(target).toContainText(/取消封存(待送|送出中)/)
    await expect(target.getByText('已封存', { exact: true })).toBeVisible()
    await expect.poll(() => Boolean(release)).toBe(true)
    release()
    await expect(target.getByText('已封存', { exact: true })).toHaveCount(0)
    await expect.poll(() => queue(page)).toEqual([])
    expect(requests.filter(request => request.path.endsWith('/ops')).map(request => request.body.ops[0].expect))
      .toEqual([{ rev: 8 }, { rev: 9 }])
    expect(await readLogin(page)).toEqual(login)
    expect(await storage(page, 'accountSettings', 'getAll')).toEqual(accountSettings)
    expect(requests.filter(request => /\/(logout|pin)$/.test(request.path))).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await photo(page, `取消封存-${width}`)
  })
}

test('已封存班仍可查閱廣場，發布與學生點收事前停用', async ({ page, context }) => {
  await intercept(context)
  await boot(page)
  await signIn(page)
  await cardButton(page, archived.value.name).click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await expect(button(page, '發布新任務')).toBeDisabled()
  await expect(button(page, '學生點收')).toBeDisabled()
  await expect(page.getByText('這個班已封存，不能再記', { exact: true }).first()).toBeVisible()
  await expect(page.locator('.ppt-plaza')).toBeVisible()
  expect(await queue(page)).toEqual([])
})

test('示範封存、重整及取消封存全程零後端請求', async ({ page, context }) => {
  const requests = await intercept(context)
  await boot(page, '?demo=1')
  await back(page).click()
  const opener = page.getByRole('button', { name: '更多：封存這個班', exact: true })
  await opener.click()
  await command(page, '封存這個班').click()
  await expect(page.getByText('已封存', { exact: true })).toBeVisible()
  await page.reload()
  await button(page, '返回列表').click()
  await expect(page.getByText('已封存', { exact: true })).toBeVisible()
  await button(page, '進入村莊').click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await expect(button(page, '發布新任務')).toBeDisabled()
  await back(page).click()
  await page.getByRole('button', { name: '更多：取消封存', exact: true }).click()
  await command(page, '取消封存').click()
  await expect(opener).toBeVisible()
  expect(await queue(page)).toEqual([])
  expect(requests).toEqual([])
})

test('同帳雙頁各按一次只產生一筆封存，停用選單仍能讀取原因並還焦', async ({ page, context }) => {
  const permit = Promise.withResolvers()
  const item = { ...active, rev: 8, class_seq: 8 }
  const requests = await intercept(context, async ({ route, path, body }) => {
    if (path.endsWith('/classes')) {
      await route.fulfill({ json: { classes: [item] } })
      return true
    }
    if (!path.endsWith('/ops')) return false
    await permit.promise
    const opId = body.ops[0].op_id
    await route.fulfill({ json: { class_seq: 9, server_time: new Date().toISOString(), receipts: [{
      op_id: opId, status: 'committed', code: 'OK', class_seq: 9, committed_at: new Date().toISOString(),
      replayed: false, warnings: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
      changes: [{ entity: 'class', key: { class_id: item.class_id }, prev_rev: 8, rev: 9, value: { status: 'archived' } }],
    }] } })
    return true
  })
  try {
    await boot(page)
    await signIn(page)
    const peer = await context.newPage()
    await boot(peer)
    const more = root => card(root, item.value.alias).getByRole('button', { name: /^更多/ })
    for (const root of [page, peer]) {
      await more(root).click()
      await expect(command(root, '封存這個班')).toBeEnabled()
    }
    await Promise.all([page, peer].map(root => command(root, '封存這個班').press('Enter')))
    await expect.poll(async () => (await queue(page)).length).toBe(1)
    await expect.poll(() => requests.filter(item => item.path.endsWith('/ops')).length).toBe(1)
    await expect(card(page, item.value.alias)).toContainText(/封存(待送|送出中)/)
    await expect(card(peer, item.value.alias)).toContainText(/封存(待送|送出中)/)
    if (await command(peer, '封存這個班').count() === 0) await more(peer).press('Space')
    const disabled = command(peer, '封存這個班')
    await expect(disabled).toBeDisabled()
    await expect(disabled).toHaveAccessibleDescription('班級資料更新中，請稍候')
    await disabled.press('ArrowDown')
    await disabled.press('Enter')
    await disabled.press('Escape')
    await expect(more(peer)).toBeFocused()
    await more(peer).press('Enter')
    await peer.keyboard.press('Shift+Tab')
    await expect(disabled).toHaveCount(0)
    expect(await queue(page)).toHaveLength(1)
    permit.resolve()
    await expect.poll(() => queue(page)).toEqual([])
    await expect(card(peer, item.value.alias).getByText('已封存', { exact: true })).toBeVisible()
    expect(requests.filter(item => item.path.endsWith('/ops'))).toHaveLength(1)
  } finally {
    permit.resolve()
  }
})

test('離線封存與取消封存重整後照原編號送出，遺失回應重送原件', async ({ page, context }) => {
  let browserOffline = false
  await page.addInitScript(() => {
    if (sessionStorage.getItem('archive-offline') === '1') {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    }
  })
  async function setOffline(offline) {
    browserOffline = offline
    await page.evaluate(value => {
      if (value) sessionStorage.setItem('archive-offline', '1')
      else sessionStorage.removeItem('archive-offline')
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: !value })
      window.dispatchEvent(new Event(value ? 'offline' : 'online'))
    }, offline)
  }
  let item = { ...active, rev: 8, class_seq: 8 }
  const receipts = new Map()
  const attempts = []
  const requests = await intercept(context, async ({ route, path, body }) => {
    if (browserOffline) {
      await route.abort('internetdisconnected')
      return true
    }
    if (path.endsWith('/classes')) {
      await route.fulfill({ json: { classes: [item] } })
      return true
    }
    if (/\/read\/(state|changes)$/.test(path)) {
      await route.fulfill({ json: {
        class_seq: item.class_seq, rows: [{ entity: 'class', rev: item.rev, key: { class_id: item.class_id }, value: item.value }],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(path.endsWith('/state') ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, transactions: [], operations: [] }),
      } })
      return true
    }
    if (!path.endsWith('/ops')) return false
    const [op] = body.ops
    attempts.push(op)
    let receipt = receipts.get(op.op_id)
    if (!receipt) {
      const previous = item
      item = { ...previous, rev: previous.rev + 1, class_seq: previous.class_seq + 1,
        value: { ...previous.value, status: op.payload.status } }
      receipt = { op_id: op.op_id, status: 'committed', code: 'OK', class_seq: item.class_seq,
        committed_at: new Date().toISOString(), replayed: false,
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        changes: [{ entity: 'class', key: { class_id: item.class_id }, prev_rev: previous.rev, rev: item.rev,
          value: { status: item.value.status } }], warnings: [] }
      receipts.set(op.op_id, receipt)
      if (op.payload.status === 'archived') {
        await route.abort()
        return true
      }
    }
    await route.fulfill({ json: { class_seq: item.class_seq, server_time: new Date().toISOString(), receipts: [receipt] } })
    return true
  })
  await page.clock.install({ time: new Date(now) })
  await page.goto(origins().web.origin)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await expect.poll(async () => (await storage(page, 'confirmedRows', 'getAll')).some(row => row.entity === 'class')).toBe(true)
  await back(page).click()
  const target = card(page, active.value.alias)
  const more = target.getByRole('button', { name: /^更多/ })
  for (const [label, status, rev] of [['封存這個班', 'archived', 8], ['取消封存', 'active', 9]]) {
    await setOffline(true)
    await expect(page.getByText('這台裝置存過的班', { exact: true })).toBeVisible()
    await more.click()
    await command(page, label).click()
    await expect.poll(async () => (await queue(page)).map(op => op.expect)).toEqual([{ rev }])
    const [saved] = await queue(page)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(target).toBeVisible()
    await expect.poll(async () => (await queue(page)).map(op => op.op_id)).toEqual([saved.op_id])
    await setOffline(false)
    await expect.poll(() => attempts.filter(op => op.op_id === saved.op_id).length, { timeout: 15_000 })
      .toBe(status === 'archived' ? 2 : 1)
    await expect.poll(() => queue(page)).toEqual([])
    await expect(target.getByText('已封存', { exact: true })).toHaveCount(Number(status === 'archived'))
  }
  expect(attempts).toHaveLength(3)
  expect(attempts[0]).toEqual(attempts[1])
  expect(new Set(attempts.map(op => op.op_id)).size).toBe(2)
  expect(requests.filter(entry => entry.path.endsWith('/logout'))).toEqual([])
})

for (const width of [1180, 820, 390]) {
  test(`${width} 長班名及無有效版本卡，外點與鍵盤都不會送件`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 })
    const name = '測試班' + 'CLASSROOM'.repeat(42)
    const item = { ...active, rev: 0, value: { ...active.value, alias: name } }
    const requests = await intercept(context, async ({ route, path, body }) => {
      if (path.endsWith('/read/state') && body.class_id === item.class_id) {
        await route.abort()
        return true
      }
      if (!path.endsWith('/classes')) return false
      await route.fulfill({ json: { classes: [archived, item] } })
      return true
    })
    await boot(page)
    await signIn(page)
    const target = card(page, name)
    const opener = target.getByRole('button', { name: /^更多/ })
    await expect(target.getByRole('heading')).toHaveText(name)
    await opener.press('Space')
    const action = command(page, '封存這個班')
    await expect(action).toBeFocused()
    await expect(action).toBeDisabled()
    await expect(action).toHaveAccessibleDescription('班級狀態暫時讀不到')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await target.getByRole('heading').click()
    await expect(action).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await queue(page)).toEqual([])
    expect(requests.filter(request => request.path.endsWith('/ops'))).toEqual([])
  })
}
