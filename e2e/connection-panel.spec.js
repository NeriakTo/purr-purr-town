import { expect, test } from '@playwright/test'
import process from 'node:process'
import { boot, button, cardButton, changeLogin, denied, dialog as loginDialog, intercept, origins, password, response, renewedToken,
  secondTeacher, secondToken, signIn, active } from './teacher-entry-fixture.js'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { passport } from './passport-fixture.js'

const DAY = 86_400_000
const fixed = new Date(2026, 11, 2, 0, 0)
const head = page => page.locator('[data-sync-kind]')
const banner = page => page.locator('[data-banner]')
const panel = page => page.getByRole('dialog', { name: '連線與待送', exact: true })
const runFixture = (page, group, action, ...args) =>
  page.evaluate(([g, a, values]) => window.__pptTest[g][a](...values), [group, action, args])
const fixture = (page, action, ...args) => runFixture(page, 'connection', action, ...args)
const demo = (page, action, ...args) => runFixture(page, 'demoClass', action, ...args)
const inputs = (page, patch) => runFixture(page, 'shell', 'setSyncInputs', patch)
const navigate = (page, view) => runFixture(page, 'shell', 'navigate', view)
const pick = (operation, code, current) => ({ ...operation, reason: code, code, current })
const action = (type, payload) => ({ type, payload })
const task_id = '測試作業01'
const changeStatus = (index = 1) => ({ ...action('submission.set_status', {
  student_id: studentIdOf(index), task_id, status: 'late',
}), expect: { rev: 1 } })
const stateFor = (rev = 2) => ({ rev, value: { status: 'on_time' }, actor: { name: '測試02' }, committed_at: fixed.toISOString() })
const saved = (op_id, status, code = 'OK') => ({ op_id, status, code, class_seq: status === 'committed' ? 1 : null,
  committed_at: status === 'committed' ? fixed.toISOString() : null, replayed: true,
  result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] }, changes: [], warnings: [] })

async function startDemo(page) {
  await page.clock.setFixedTime(fixed)
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.connection))
  await demo(page, 'enter')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
}

async function show(page, opener = head(page)) {
  await opener.click()
  await expect(panel(page)).toHaveCount(1)
  return panel(page)
}

async function shot(page, info, name) {
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
}

for (const width of [1180, 820, 390]) {
  test(`同一面板在兩頁共用待送資料，四欄可讀可操作（${width}）`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    await startDemo(page)
    const longName = '測試作業'.repeat(40)
    await fixture(page, 'confirmed', [{
      entity: 'task', key: { task_id }, rev: 1, class_seq: 2,
      value: { title: '數學習作', page_text: 'p.12', task_type: '作業', due_on: '2026-12-02', voided: false },
    }])
    await fixture(page, 'pending', [
      ...Array.from({ length: 12 }, (_, index) => action('submission.set_status', {
        student_id: studentIdOf(index + 1), task_id, status: ['on_time', 'late', 'missing'][index % 3],
      })),
      action('task.publish', { title: longName }),
    ])
    for (const view of ['map', 'work']) {
      await navigate(page, view)
      await expect(head(page)).toHaveAccessibleName('待送 13')
      await head(page).focus()
      await page.keyboard.press('Enter')
      const box = panel(page)
      await expect(box).toHaveCount(1)
      await expect(box).toBeFocused()
      for (const heading of ['學生', '作業或動作', '建立時間', '狀態']) {
        await expect(box.getByRole('columnheader', { name: heading, exact: true })).toBeVisible()
      }
      await expect(box).toContainText('待送 13 筆')
      await expect(box).toContainText('測試01')
      await expect(box.getByRole('row').filter({ hasText: '測試01' })
        .getByRole('cell', { name: '數學習作 p.12 記準時', exact: true })).toBeVisible()
      if (view === 'map') await shot(page, info, `面板-${width}`)
      const last = box.getByRole('row').filter({ hasText: longName })
      await expect(last).toContainText('全班')
      const dismiss = button(box, '關閉')
      await page.keyboard.press('Tab')
      await expect(dismiss).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(button(last, '放棄')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(dismiss).toBeFocused()
      await last.scrollIntoViewIfNeeded()
      await expect(last).toBeInViewport()
      expect(await box.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
      const sizes = await box.getByRole('button').evaluateAll(buttons => buttons.map(node => {
        const { width, height } = node.getBoundingClientRect()
        return Math.min(Number(width.toFixed(3)), Number(height.toFixed(3)))
      }))
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44)
      expect(await last.getByText(longName).evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(12)
      await page.keyboard.press('Escape')
      await expect(head(page)).toBeFocused()
    }
  })
}

for (const delta of [0, 1]) {
  test(`七天邊界跨越 ${delta} 毫秒才顯示逾期橫幅`, async ({ page }, info) => {
    await startDemo(page)
    await demo(page, 'createPending', 1, { ageMs: 7 * DAY + delta })
    await expect(head(page)).toHaveAccessibleName('待送 1')
    if (delta === 0) {
      await expect(banner(page)).toHaveCount(0)
      return
    }
    await expect(banner(page)).toHaveAttribute('data-banner', 'old')
    await shot(page, info, '逾七天')
    await inputs(page, { stuck: 1 })
    await expect(head(page)).toHaveAccessibleName('卡住 1')
    await expect(banner(page)).toHaveAttribute('data-banner', 'old')
    await demo(page, 'expireLogin')
    await expect(banner(page)).toHaveAttribute('data-banner', 'login')
    await inputs(page, { offline: true })
    await expect(banner(page)).toHaveAttribute('data-banner', 'offline')
    await expect(banner(page)).toContainText('恢復連線後要重新登入')
    const box = await show(page)
    await expect(button(box, '重新登入').first()).toBeDisabled()
    await expect(box).toContainText('連線後可以重新登入')
    await shot(page, info, '離線加到期')
  })
}

test('待送列區分送出、退避、暫停、結果確認及放棄，演示資料沒有成立收據', async ({ page }) => {
  const posts = []
  page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()) })
  await startDemo(page)
  const [first, sending, retry, purchase, item, cancel] = await fixture(page, 'pending', [
    changeStatus(), changeStatus(2), changeStatus(3), action('shop.purchase', { student_id: studentIdOf(4) }),
    action('inventory.use', { student_id: studentIdOf(5) }), changeStatus(6),
  ])
  await fixture(page, 'patch', first, { status: 'paused', lastCode: 'INTERNAL_ERROR' })
  await fixture(page, 'patch', sending, { status: 'sending' })
  await fixture(page, 'patch', retry, { nextAttemptAt: fixed.valueOf() + DAY, lastCode: 'UPSTREAM_UNREACHABLE' })
  for (const id of [purchase, item]) await fixture(page, 'patch', id, { lastCode: 'RESPONSE_LOST', nextAttemptAt: fixed.valueOf() + DAY })
  await fixture(page, 'patch', cancel, { status: 'cancelling' })
  const box = await show(page, button(banner(page), '查看'))
  await expect(box).toContainText('後面還有 5 筆在等它')
  await expect(box).toContainText('送出中')
  await expect(box).toContainText('還沒送成，稍後自動再試')
  await expect(box.getByText('結果確認中', { exact: true })).toHaveCount(2)
  await expect(box).toContainText('放棄中，等伺服器回覆')
  await expect(button(box, '再試一次')).toBeVisible()
  await expect(box.getByText('給維護者的回報碼', { exact: true }).first()).toBeVisible()
  expect(posts).toEqual([])
})

test('三處的需要處理同為九則，批次只移除同原因已顯示的七則', async ({ page }, info) => {
  const posts = []
  page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()) })
  await startDemo(page)
  const ids = await fixture(page, 'records', [
    ...Array.from({ length: 7 }, (_, i) => pick(changeStatus(i + 1), 'NOT_FOUND')),
    pick(changeStatus(1), 'NOT_FOUND'),
    pick(changeStatus(9), 'ENTITY_INACTIVE'),
    { ...pick(changeStatus(10), 'CLASS_FORBIDDEN'), reason: 'CANCEL_CLASS_FORBIDDEN' },
  ])
  await expect(head(page)).toHaveAccessibleName('要處理 9')
  await expect(banner(page)).toContainText('有 9 則需要處理')
  const box = await show(page, button(banner(page), '查看'))
  await expect(box).toContainText('需要處理 9 則')
  expect((await fixture(page, 'inspect')).attention.map(row => row.op_id).sort()).toEqual([...ids].sort())
  await expect(box.getByText('1 測試01 · 作業點收', { exact: true })).toHaveCount(1)
  await expect(box).toContainText('找不到原資料，共 7 則')
  await shot(page, info, '同原因批次前')
  await button(box, '全部知道了').click()
  await expect(box).toContainText('需要處理 2 則')
  await expect(banner(page)).toContainText('有 2 則需要處理')
  await expect(head(page)).toContainText('要處理 2')
  await expect(button(box, '再試放棄')).toBeVisible()
  await shot(page, info, '同原因批次後及失權')
  expect((await fixture(page, 'inspect')).attention.map(row => row.op_id).sort()).toEqual(ids.slice(-2).sort())
  expect(posts).toEqual([])
})

test('衝突列展示原意與目前版本，仍要改只排一筆新操作', async ({ page }) => {
  await startDemo(page)
  const [id] = await fixture(page, 'records', [pick(changeStatus(), 'STALE_STATE', stateFor())])
  const box = await show(page)
  await expect(box).toContainText('遲交')
  await expect(box).toContainText('準時')
  await expect(box).toContainText('測試02')
  await button(box, '仍要改').dblclick()
  await expect.poll(async () => (await fixture(page, 'inspect')).queue.length).toBe(1)
  const { queue: [sent], attention } = await fixture(page, 'inspect')
  expect(sent).toMatchObject({ type: changeStatus().type, payload: changeStatus().payload })
  expect(sent.expect).toEqual({ rev: 2 })
  expect(sent.op_id).not.toBe(id)
  expect(attention).toEqual([])
})

test('仍要改再次被拒時，顯示新證據並等老師決定', async ({ page, context }) => {
  const submissions = []
  await intercept(context, async ({ route, path, body }) => {
    if (path !== '/api/v2/ops') return false
    submissions.push(...body.ops)
    await route.fulfill({ json: { server_time: fixed.toISOString(), class_seq: 1, receipts: body.ops.map(({ op_id }) => ({
      ...saved(op_id, 'rejected', 'STALE_STATE'),
      current: { ...stateFor(3), value: { status: 'missing' }, actor: { name: '測試03' } },
    })) } })
    return true
  })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await expect(head(page)).toHaveAccessibleName('已同步')
  const [original] = await fixture(page, 'records', [pick(changeStatus(), 'STALE_STATE', stateFor())])
  const box = await show(page)
  await button(box, '仍要改').click()
  await expect(box).toContainText('又衝突：現在是缺交')
  await expect(box).toContainText('測試03')
  expect(submissions).toHaveLength(1)
  expect(submissions[0]).toMatchObject({ expect: { rev: 2 }, payload: changeStatus().payload })
  expect(submissions[0].op_id).not.toBe(original)
  const result = await fixture(page, 'inspect')
  expect(result.queue).toEqual([])
  expect(result.attention).toHaveLength(1)
  expect(result.attention[0]).toMatchObject({ op_id: submissions[0].op_id, current: { rev: 3 } })
  await button(box, '不改了').click()
  await expect(box).toContainText('需要處理 0 則')
  expect(submissions).toHaveLength(1)
})

test('批次按下前有已顯示成員換成其他拒收原因時，保留全組供重看', async ({ page }) => {
  await startDemo(page)
  const [changed, unchanged] = await fixture(page, 'records', [1, 2].map(index =>
    pick(action('shop.purchase', { student_id: studentIdOf(index) }), 'OUT_OF_STOCK')))
  const box = await show(page)
  const all = button(box, '全部知道了')
  await expect(all).toBeVisible()
  await fixture(page, 'replaceRecord', changed, { reason: 'PRICE_CHANGED', code: 'PRICE_CHANGED' })
  await all.click()
  await expect(box).toContainText('未完成，請再試一次')
  const result = await fixture(page, 'inspect')
  expect(result.queue).toEqual([])
  expect(result.attention).toEqual(expect.arrayContaining([
    expect.objectContaining({ op_id: changed, reason: 'PRICE_CHANGED' }),
    expect.objectContaining({ op_id: unchanged, reason: 'OUT_OF_STOCK' }),
  ]))
  await expect(all).toHaveCount(0)
})

for (const mode of ['cancelled', 'committed', 'held', 'rejected', 'forbidden', 'bug']) {
  test(`放棄使用原編號並依伺服器回應處置（${mode}）`, async ({ page, context }) => {
    let attempts = 0
    const requests = await intercept(context, async ({ route, path, body }) => {
      if (path === '/api/v2/ops') {
        await route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR' } } })
        return true
      }
      if (path !== '/api/v2/ops/cancel') return false
      const retry = ++attempts > 1
      if (mode === 'forbidden' && !retry) await denied(route, 403, 'CLASS_FORBIDDEN')
      else if (mode === 'bug') await route.fulfill({ json: { server_time: fixed.toISOString(),
        receipt: saved(body.op_id, 'rejected', 'INVALID_PAYLOAD') } })
      else {
        const status = retry ? 'cancelled' : mode
        await route.fulfill({ json: { server_time: fixed.toISOString(),
          receipt: saved(body.op_id, status, status === 'rejected' ? 'INSUFFICIENT_BALANCE' : 'OK') } })
      }
      return true
    })
    await boot(page)
    await signIn(page)
    await cardButton(page, active.value.alias ?? active.value.name).click()
    await expect(head(page)).toHaveAccessibleName('已同步')
    await context.setOffline(true)
    await expect(head(page)).toHaveAccessibleName('離線')
    const [id] = await fixture(page, 'pending', [changeStatus()])
    const box = await show(page)
    await button(box, '放棄').click()
    await expect(box).toContainText('放棄中，等伺服器回覆')
    expect((await fixture(page, 'inspect')).queue.map(op => op.op_id)).toEqual([id])
    expect(attempts).toBe(0)
    await context.setOffline(false)
    await expect.poll(() => attempts).toBe(1)
    if (mode === 'forbidden') {
      await expect(box).toContainText('目前無法存取這個班級')
      expect((await fixture(page, 'inspect')).queue.map(op => op.op_id)).toEqual([id])
      await button(box, '放棄').click()
      await expect.poll(() => attempts).toBe(2)
    }
    await expect.poll(async () => (await fixture(page, 'inspect')).queue.map(op => op.op_id)).toEqual([])
    expect(requests.filter(({ path }) => path === '/api/v2/ops/cancel').map(({ body }) => body.op_id)).toEqual(
      mode === 'forbidden' ? [id, id] : [id])
    if (mode === 'committed') await expect(box).toContainText('這一筆其實已經送到並成立')
    if (mode === 'held') await expect(box).toContainText('已轉待確認')
    if (mode === 'rejected') await expect(box).toContainText('點數不足')
    if (mode === 'bug') await expect(box).toContainText('程式問題')
  })
}

test('面板重新登入保留班級頁面，只有同帳號的收據能結案', async ({ page, context }) => {
  let reply
  const requests = await intercept(context, async ({ route, path, auth, body }) => {
    if (path === '/api/v2/auth/login' && reply === 'wrong') {
      await denied(route, 401, 'LOGIN_FAILED')
      return true
    }
    if (path === '/api/v2/auth/login' && reply === 'other') {
      await route.fulfill({ json: response(secondTeacher, secondToken) })
      return true
    }
    if (path === '/api/v2/auth/login' && reply === 'success') {
      await route.fulfill({ json: response(undefined, renewedToken) })
      return true
    }
    if (path !== '/api/v2/ops') return false
    if (auth !== renewedToken) await denied(route, 401, 'AUTH_EXPIRED')
    else await route.fulfill({ json: { server_time: fixed.toISOString(), class_seq: 1,
      receipts: body.ops.map(item => saved(item.op_id, 'committed')) } })
    return true
  })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias ?? active.value.name).click()
  await expect(head(page)).toHaveAccessibleName('已同步')
  const [id] = await fixture(page, 'pending', [changeStatus()])
  await expect(head(page)).toHaveAccessibleName('請登入')
  const box = await show(page)
  const relogin = button(box, '重新登入').first()
  await relogin.click()
  await expect(loginDialog(page)).toContainText('測試01')
  await page.keyboard.press('Escape')
  await expect(relogin).toBeFocused()
  await relogin.click()
  await password(loginDialog(page)).fill('測試01')
  for (const [mode, error] of [['wrong', '密碼不正確'], ['other', '請用原老師帳號重新登入']]) {
    reply = mode
    await button(loginDialog(page), '重新登入').click()
    await expect(loginDialog(page).getByRole('alert')).toHaveText(error)
    expect((await fixture(page, 'inspect')).queue.map(op => op.op_id)).toEqual([id])
  }
  reply = 'success'
  await button(loginDialog(page), '重新登入').click()
  await expect(box).toBeVisible()
  await expect.poll(async () => (await fixture(page, 'inspect')).queue).toEqual([])
  expect(requests.filter(({ path }) => path === '/api/v2/ops').map(({ body }) => body.ops[0].op_id)).toEqual([id, id])
  expect(await page.locator('[data-page]').getAttribute('data-page')).toBe('map')
})

test('演示面板不顯示其他帳號的學生或動作，只列筆數', async ({ page }) => {
  await startDemo(page)
  await fixture(page, 'pending', [changeStatus(1)])
  await page.evaluate(async scope => {
    const state = await window.__pptTest.connection.inspect()
    const database = await new Promise(resolve => {
      const request = indexedDB.open('ppt-revamp')
      request.onsuccess = () => resolve(request.result)
    })
    const tx = database.transaction('queuedOps', 'readwrite')
    tx.objectStore('queuedOps').put({ ...state.queue[0], accountId: 'test-other', classId: scope.classId,
      op_id: crypto.randomUUID(), payload: { title: '測試其他帳號內容' } })
    await new Promise(resolve => { tx.oncomplete = resolve })
    database.close()
  }, DEMO_SCOPE)
  await inputs(page, { wait: 1 })
  const box = await show(page)
  await expect(box).toContainText('有 1 筆是另一個帳號留下的，換回那個帳號才會送出')
  await expect(box).not.toContainText('測試其他帳號內容')
  await expect(box).toContainText('待送 1 筆')
})

test('面板保留舊證據，過期的「仍要改」不會套用新版本', async ({ page }) => {
  await startDemo(page)
  const [id] = await fixture(page, 'records', [pick(changeStatus(), 'STALE_STATE', stateFor())])
  const box = await show(page)
  await expect(box).toContainText('準時')
  await fixture(page, 'replaceCurrent', id, { ...stateFor(3), value: { status: 'missing' } })
  await button(box, '仍要改').click()
  await expect(box).toContainText('未完成，請再試一次')
  const result = await fixture(page, 'inspect')
  expect(result.queue).toEqual([])
  expect(result.attention).toMatchObject([{ op_id: id, current: { rev: 3 } }])
})

test('讀取錯誤只顯示中性狀態，恢復後從現有入口即時更新', async ({ page }) => {
  await startDemo(page)
  const box = await show(page)
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      if (mode === 'readonly' && Array.isArray(stores) && stores.includes('queuedOps') && stores.includes('needsAttention')) {
        throw new Error('測試內容不可顯示')
      }
      return original.call(this, stores, mode, ...rest)
    }
    window.restoreConnectionRead = () => { IDBDatabase.prototype.transaction = original }
  })
  await inputs(page, { offline: true })
  await expect(box).toContainText('目前無法讀取連線與待送')
  await expect(box).not.toContainText('測試內容不可顯示')
  await expect(head(page)).toHaveCount(0)
  await page.evaluate(() => window.restoreConnectionRead())
  await inputs(page, { offline: false })
  await expect(box).toContainText('待送 0 筆')
})

test('原放棄收據提供新復原操作，重開不可重複排入', async ({ page }) => {
  await startDemo(page)
  const [id] = await fixture(page, 'records', [{
    ...changeStatus(), reason: 'CANCEL_ALREADY_SETTLED', code: 'OK', receipt: saved('待回填', 'committed'),
  }])
  const box = await show(page)
  await expect(box).toContainText('這一筆其實已經送到並成立')
  await expect(box).toContainText('待送 0 筆')
  await expect(box).not.toContainText('需要處理 1 則')
  await button(box, '復原').dblclick()
  await expect.poll(async () => (await fixture(page, 'inspect')).queue.length).toBe(1)
  const [undo] = (await fixture(page, 'inspect')).queue
  expect(undo.type).toBe('op.undo')
  expect(undo.payload.target_op_id).toBe(id)
  expect(undo.op_id).not.toBe(id)
  await page.keyboard.press('Escape')
  await show(page)
  await expect(button(box, '復原')).toHaveCount(0)
})

for (const outcome of ['committed', 'rejected']) {
  test(`復原送出 ${outcome} 以原識別核對並保留結案證據`, async ({ page, context }) => {
    const submissions = []
    let release
    const gate = new Promise(resolve => { release = resolve })
    await intercept(context, async ({ path, route, body }) => {
      if (path !== '/api/v2/ops') return false
      submissions.push(...body.ops)
      await gate
      const receipts = body.ops.map(({ op_id }) => ({
        ...saved(op_id, outcome, outcome === 'committed' ? 'OK' : 'UNDO_CONFLICT'),
        ...(outcome === 'rejected' && { current: { ...stateFor(), reason: 'basis_changed' } }),
      }))
      await route.fulfill({ json: { server_time: fixed.toISOString(), class_seq: 1, receipts } })
      return true
    })
    await boot(page)
    await signIn(page)
    await cardButton(page, active.value.alias).click()
    await expect(head(page)).toHaveAccessibleName('已同步')
    const [original] = await fixture(page, 'records', [{
      ...changeStatus(), reason: 'CANCEL_ALREADY_SETTLED', code: 'OK', receipt: saved('待回填', 'committed'),
    }])
    const box = await show(page)
    try {
      await button(box, '復原').dblclick()
      await expect.poll(() => submissions.length).toBe(1)
      expect(submissions[0]).toMatchObject({ type: 'op.undo', payload: { target_op_id: original } })
      expect(submissions[0].op_id).not.toBe(original)
      await expect(box).toContainText('待送 1 筆')
      await expect(box).not.toContainText('復原操作已同步')
    } finally {
      release()
    }
    await expect(box).toContainText('待送 0 筆')
    await page.keyboard.press('Escape')
    await show(page)
    if (outcome === 'committed') {
      await expect(box).toContainText(/復原操作\s*已同步/)
      expect((await fixture(page, 'inspect')).attention).toContainEqual(expect.objectContaining({
        op_id: original, undoOpId: submissions[0].op_id,
        undoReceipt: expect.objectContaining({ op_id: submissions[0].op_id, status: 'committed' }),
      }))
    } else {
      await button(box, '這一筆撤不了').click()
      await expect(page.getByRole('alertdialog', { name: '這一筆撤不了' })).toContainText('測試02')
      expect((await fixture(page, 'inspect')).attention).toContainEqual(expect.objectContaining({
        op_id: submissions[0].op_id, code: 'UNDO_CONFLICT',
      }))
    }
    expect(submissions).toHaveLength(1)
  })
}

for (const search of ['?demo=1', '?demo=1&scenario=comments']) {
  test(`公開示範 ${search} 可操作面板並保留待送，零後端請求`, async ({ page, context }) => {
    const calls = await intercept(context)
    await boot(page, search)
    await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
    const box = await show(page)
    const snapshot = await fixture(page, 'inspect')
    await expect(box).toContainText(`待送 ${snapshot.queue.length} 筆`)
    await expect(box).not.toContainText('這一筆其實已經送到並成立')
    await page.keyboard.press('Escape')
    await expect(head(page)).toBeFocused()
    await button(page.getByRole('banner'), '進入小鎮').click()
    await show(page)
    await expect(box).toContainText(`待送 ${snapshot.queue.length} 筆`)
    expect(calls).toEqual([])
  })
}

async function markDemoTask(page, task = page.locator('.ppt-today-card__body')) {
  await task.click()
  const student = page.locator(`[data-checkin-student="${studentIdOf(1)}"]`)
  await student.getByRole('button', { name: /護照/ }).click()
  const card = passport(page).locator('.ppt-passport-checkin')
  await card.getByRole('combobox', { name: '改狀態', exact: true }).selectOption('on_time')
  await button(card, '儲存狀態').click()
  await expect(card.getByRole('status')).toHaveText('待送')
  await button(passport(page), '關閉').click()
  await expect(passport(page)).toHaveCount(0)
  await button(page, '離開').click()
}

for (const [width, height] of [[1180, 820], [390, 844]]) {
  test(`公開示範放棄待送，重載仍已同步，零後端請求（${width}）`, async ({ page, context }, info) => {
    const requests = await intercept(context)
    await page.setViewportSize({ width, height })
    await boot(page, '?demo=1&scenario=review')
    await button(page.getByRole('banner'), '進入小鎮').click()
    await markDemoTask(page)
    await expect(head(page)).toHaveAccessibleName('待送 1')
    const box = await show(page)
    const row = box.getByRole('row').filter({ hasText: '測試01' })
    await button(row, '放棄').click()
    await expect(row).toHaveCount(0)
    await expect(box).toContainText('待送 0 筆')
    await expect(head(page)).toHaveAccessibleName('已同步')
    await shot(page, info, `示範放棄後-${width}`)

    await page.reload()
    await expect(head(page)).toHaveAccessibleName('已同步')
    await show(page)
    await expect(box).toContainText('待送 0 筆')
    await expect(row).toHaveCount(0)
    expect(requests).toEqual([])
  })

  test(`公開示範發布與點收都顯示待送作業的名稱和頁碼（${width}）`, async ({ page, context }, info) => {
    const requests = await intercept(context)
    await page.setViewportSize({ width, height })
    await boot(page, '?demo=1')
    await button(page.getByRole('banner'), '進入小鎮').click()
    await button(page, '發布新任務').click()
    const form = page.locator('.ppt-today-form')
    await form.getByLabel('任務名稱', { exact: true }).fill('測試作業')
    await form.getByLabel('頁碼', { exact: true }).fill('p.1')
    await form.getByLabel('截止日', { exact: true }).fill('2026-12-02')
    await button(form, '發布').click()
    const published = page.locator('.ppt-today-card__body')
      .filter({ has: page.getByText('測試作業 p.1', { exact: true }) })
    await markDemoTask(page, published)
    await expect(head(page)).toHaveAccessibleName('待送 2')
    const box = await show(page)
    const publish = box.getByRole('row').filter({ hasText: '全班' })
    const checkin = box.getByRole('row').filter({ hasText: '測試01' })
    await expect(publish.getByRole('cell', { name: '測試作業 p.1', exact: true })).toBeVisible()
    await expect(checkin.getByRole('cell', { name: '測試作業 p.1 記準時', exact: true })).toBeVisible()
    await shot(page, info, `待送作業列-${width}`)

    await button(checkin, '放棄').click()
    await expect(checkin).toHaveCount(0)
    await expect(publish).toBeVisible()
    await expect(box).toContainText('待送 1 筆')
    await expect(head(page)).toHaveAccessibleName('待送 1')
    expect(requests).toEqual([])
  })
}

test('一般測試入口的假班離線放棄仍等待伺服器回覆', async ({ page, context }) => {
  const requests = await intercept(context)
  await startDemo(page)
  await context.setOffline(true)
  await fixture(page, 'pending', [changeStatus()])
  const box = await show(page)
  await button(box, '放棄').click()
  await expect(box).toContainText('放棄中，等伺服器回覆')
  await context.setOffline(false)
  await startDemo(page)
  await show(page)
  await expect(box).toContainText('放棄中，等伺服器回覆')
  expect(requests).toEqual([])
})

const undoCases = [
  ['status-changed', 'basis_changed', 'submission.set_status', [], '準時'],
  ['correction-changed', 'basis_changed', 'correction.mark_returned', [], '後來被改過，原本的動作是訂正'],
  ['legacy-resolved', 'basis_changed', 'submission.set_status', [], '準時'],
  ['open-round', 'open_round_exists', 'correction.cancel', ['不復原'], '另有一輪訂正還沒結束'],
  ['effect-active', 'effect_already_active', 'submission.set_status', [], '準時'],
  ['tx-corrected', 'tx_changed_later', 'tx.correct', ['不處理'], '目前金額'],
  ['tx-reversed', 'tx_changed_later', 'tx.correct', ['不處理'], '已退回'],
  ['item-changed', 'item_state_changed', 'shop.purchase', [], '道具已使用'],
]

for (const [card, reason, type, allowed, current] of undoCases) {
  test(`撤不了分流 ${card} 使用原證據，只保留能走的路`, async ({ page }, info) => {
    await startDemo(page)
    await fixture(page, 'undoConflict', {
      type, current: { ...stateFor(), reason, ...(card === 'item-changed' && { value: { status: 'used' } }),
        effective_amount: 5, reversed: card === 'tx-reversed' },
      legacy: card === 'legacy-resolved',
    })
    const box = await show(page)
    const opener = button(box, '這一筆撤不了')
    await opener.click()
    const blocked = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
    await expect(blocked).toContainText('現在')
    await expect(blocked).toContainText(current)
    await expect(blocked).toContainText('誰改的')
    await expect(blocked).toContainText('測試02')
    await expect(blocked).not.toContainText('帶到：')
    await expect(blocked.getByRole('button')).toHaveText([...allowed, '關掉'])
    if (card === 'open-round') await shot(page, info, '撤不了巢狀分流')
    await button(blocked, allowed[0] || '關掉').click()
    await expect(opener).toBeFocused()
    expect((await fixture(page, 'inspect')).queue).toEqual([])
  })
}

test('已開啟的面板收同帳同班跨頁更新，其他分頁登出即關閉面板', async ({ page, context }) => {
  await startDemo(page)
  const another = await context.newPage()
  await startDemo(another)
  const box = await show(page)
  await expect(box).toContainText('待送 0 筆')
  await fixture(another, 'pending', [changeStatus()])
  await expect(box).toContainText('待送 1 筆')
  await expect(head(page)).toContainText('待送 1')
  await changeLogin(another, null, false)
  await expect(head(page)).toHaveCount(0)
  await expect(panel(page)).toHaveCount(0)
  await another.close()
})

test('換班後舊班晚到的唯讀快照不蓋掉新班，重回原班仍可看待送', async ({ page }) => {
  await startDemo(page)
  await fixture(page, 'pending', [changeStatus(), changeStatus(2)])
  await expect(head(page)).toHaveAccessibleName('待送 2')
  await show(page)
  await page.evaluate(() => {
    const original = IDBTransaction.prototype.addEventListener
    IDBTransaction.prototype.addEventListener = function (name, listener, options) {
      if (name !== 'complete' || this.mode !== 'readonly' || !this.objectStoreNames.contains('readOperations') ||
          !this.objectStoreNames.contains('deviceSettings') || window.releasePreviousSnapshot) {
        return original.call(this, name, listener, options)
      }
      return original.call(this, name, event => {
        window.releasePreviousSnapshot = () => listener.call(this, event)
      }, options)
    }
    window.restoreTransactionListener = () => { IDBTransaction.prototype.addEventListener = original }
  })
  await inputs(page, { offline: false, stuck: 1 })
  await page.waitForFunction(() => Boolean(window.releasePreviousSnapshot))
  await page.evaluate(() => window.restoreTransactionListener())
  await inputs(page, { stuck: 0 })
  const other = { ...DEMO_SCOPE, classId: '測試班02' }
  await runFixture(page, 'board', 'enterScope', other)
  await expect(panel(page)).toHaveCount(0)
  await expect(head(page)).toHaveAccessibleName('已同步')
  await page.evaluate(() => window.releasePreviousSnapshot())
  const box = await show(page)
  await expect(box).toContainText('待送 0 筆')
  await runFixture(page, 'board', 'enterScope', DEMO_SCOPE)
  await expect(panel(page)).toHaveCount(0)
  await expect(head(page)).toHaveAccessibleName('待送 2')
  await expect(await show(page)).toContainText('待送 2 筆')
})

test('晚到的同原因拒收保留，清掉的則數只取按下時已呈現的一組', async ({ page }) => {
  await startDemo(page)
  const originalIds = await fixture(page, 'records', [1, 2].map(index => pick(changeStatus(index), 'NOT_FOUND')))
  const box = await show(page)
  await expect(box).toContainText('找不到原資料，共 2 則')
  const recent = await fixture(page, 'records', [pick(changeStatus(3), 'NOT_FOUND')], false)
  await button(box, '全部知道了').click()
  await expect(box).toContainText('需要處理 1 則')
  const left = (await fixture(page, 'inspect')).attention.map(row => row.op_id)
  expect(left).toEqual(recent)
  expect(left).not.toEqual(expect.arrayContaining(originalIds))
})

test('相依的拒收以一筆新決定處理，寫入失敗時原組完整保留', async ({ page }) => {
  await startDemo(page)
  const ids = await fixture(page, 'records', [
    pick(changeStatus(), 'STALE_STATE', stateFor()),
    pick({ ...changeStatus(), payload: { ...changeStatus().payload, status: 'leave' } }, 'STALE_STATE', stateFor()),
  ])
  const box = await show(page)
  await expect(box).toContainText('需要處理 1 則')
  await expect(box).toContainText('連做的 2 筆')
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'queuedOps') throw new DOMException('測試01', 'QuotaExceededError')
      return add.apply(this, args)
    }
    window.restoreAdd = () => { IDBObjectStore.prototype.add = add }
  })
  await button(box, '仍要改').click()
  await expect(box).toContainText('未完成，請再試一次')
  const failed = await fixture(page, 'inspect')
  expect(failed.queue).toEqual([])
  expect(failed.attention.map(record => record.op_id).sort()).toEqual(ids.sort())
  await page.evaluate(() => window.restoreAdd())
  await button(box, '仍要改').click()
  await expect.poll(async () => (await fixture(page, 'inspect')).queue.length).toBe(1)
  const result = await fixture(page, 'inspect')
  expect(result.attention).toEqual([])
  expect(result.queue[0]).toMatchObject({ expect: { rev: 2 }, payload: { status: 'leave' } })
})

test('每分鐘更新逾期判斷，跨午夜時不用重開面板', async ({ page }) => {
  await page.clock.install({ time: fixed })
  await startDemo(page)
  await demo(page, 'createPending', 1, { ageMs: 7 * DAY })
  await expect(head(page)).toHaveAccessibleName('待送 1')
  await expect(banner(page)).toHaveCount(0)
  const box = await show(page)
  await page.clock.setFixedTime(new Date(fixed.valueOf() + DAY + 1))
  await page.clock.runFor(60_001)
  await expect(banner(page)).toHaveAttribute('data-banner', 'old')
  await expect(box).toBeVisible()
})

test('查詢購買結果只送原識別，收到原收據前保留待送列', async ({ page, context }) => {
  const lookupIds = []
  let release
  const responseGate = new Promise(resolve => { release = resolve })
  await intercept(context, async ({ route, path, body }) => {
    if (path === '/api/v2/ops') {
      await denied(route, 503, 'INTERNAL_ERROR')
      return true
    }
    if (path !== '/api/v2/ops/lookup') return false
    lookupIds.push(...body.op_ids)
    await responseGate
    await route.fulfill({ json: { server_time: fixed.toISOString(),
      results: body.op_ids.map(id => ({ ...saved(id, 'committed'), op_type: 'shop.purchase' })) } })
    return true
  })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await expect(head(page)).toHaveAccessibleName('已同步')
  const box = await show(page)
  await expect(box).toContainText('連線中，走直連')
  const [id] = await fixture(page, 'pending', [action('shop.purchase', { student_id: studentIdOf(1) })])
  await fixture(page, 'patch', id, { attempts: 1, nextAttemptAt: fixed.valueOf() + 2 * DAY })
  await button(box, '結果確認中').click()
  try {
    await expect.poll(() => lookupIds).toEqual([id])
    expect((await fixture(page, 'inspect')).queue.map(item => item.op_id)).toEqual([id])
  } finally {
    release()
  }
  await expect(box).toContainText('待送 0 筆')
  expect((await fixture(page, 'inspect')).queue).toEqual([])
})

test('有確認名冊與作業時，「去改狀態」開同一位學生的指定作業', async ({ page }) => {
  await startDemo(page)
  const student_id = studentIdOf(1)
  await fixture(page, 'confirmed', [
    { entity: 'task', key: { task_id }, rev: 1, value: { title: task_id, type: 'homework',
      due_on: '2026-12-02', voided: false } },
    { entity: 'submission', key: { task_id, student_id }, rev: 2, value: { status: 'on_time', assignment_active: true } },
  ])
  await fixture(page, 'undoConflict', {
    type: 'submission.set_status', payload: { student_id }, current: { ...stateFor(), reason: 'basis_changed' },
  })
  const box = await show(page)
  await button(box, '這一筆撤不了').click()
  const nested = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
  await expect(button(nested, '去退扣分')).toHaveCount(0)
  await button(nested, '去改狀態').click()
  const passport = page.getByRole('dialog', { name: '測試01', exact: true })
  await expect(passport.locator('.ppt-passport')).toHaveAttribute('data-checkin-task', task_id)
  await page.keyboard.press('Escape')
  await expect(button(box, '這一筆撤不了')).toBeFocused()
})

test('有效扣分才可前往同一位學生存摺的原交易', async ({ page }) => {
  await startDemo(page)
  const student_id = studentIdOf(1)
  const transaction_id = '測試交易01'
  const receipt = saved('待回填', 'committed')
  receipt.result.effects_added.push({ subject_key: task_id, event: 'submission.late', root_transaction_id: transaction_id })
  const [targetId] = await fixture(page, 'records', [{ ...changeStatus(), reason: 'CANCEL_ALREADY_SETTLED', code: 'OK', receipt }])
  const root = { transaction_id, student_id, op_id: targetId, kind: 'rule_auto', origin: 'op', amount: -5,
    occurred_at: fixed.toISOString(), subject_type: 'task', subject_key: task_id, reason: '測試01' }
  await fixture(page, 'transactions', [root])
  await fixture(page, 'undoConflict', {
    type: 'submission.set_status', targetId, payload: { student_id }, current: { ...stateFor(), reason: 'basis_changed' },
  })
  const box = await show(page)
  const opener = button(box, '這一筆撤不了')
  await opener.click()
  const nested = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
  await button(nested, '去退扣分').click()
  const passport = page.getByRole('dialog', { name: '測試01', exact: true })
  const row = passport.locator('[data-transaction-id="測試交易01"]')
  await expect(row).toBeFocused()
  await expect(row).toContainText('-5')
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  await fixture(page, 'transactions', [{ ...root, transaction_id: '測試交易02', kind: 'reversal',
    root_transaction_id: transaction_id, amount: 5 }])
  // 重新取到有退回證據的快照後，原交易不可再退。
  await page.keyboard.press('Escape')
  await show(page)
  await opener.click()
  await expect(button(nested, '去退扣分')).toHaveCount(0)
  expect((await fixture(page, 'inspect')).queue).toEqual([])
})

test('有同學生同作業的有效輪次時，「看輪次」帶到該輪', async ({ page }) => {
  await startDemo(page)
  const student_id = studentIdOf(1)
  const correction_id = '測試輪次02'
  await fixture(page, 'confirmed', [
    { entity: 'task', key: { task_id }, rev: 1,
      value: { title: task_id, type: 'homework', due_on: '2026-12-02', voided: false } },
    { entity: 'submission', key: { task_id, student_id }, rev: 2,
      value: { status: 'on_time', assignment_active: true } },
    { entity: 'correction', key: { correction_id }, rev: 2,
      value: { student_id, task_id, status: 'required', round_no: 2, due_on: '2026-12-02' } },
  ])
  await fixture(page, 'undoConflict', {
    type: 'correction.cancel', payload: { student_id, correction_id: '測試輪次01' },
    current: { ...stateFor(), reason: 'open_round_exists', correction_id },
  })
  const box = await show(page)
  const opener = button(box, '這一筆撤不了')
  await opener.click()
  const nested = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
  await button(nested, '看輪次').click()
  const passport = page.getByRole('dialog', { name: '測試01', exact: true })
  await expect(passport.locator('[data-correction-id="測試輪次02"] h4')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  expect((await fixture(page, 'inspect')).queue).toEqual([])
})

test('暫停後手動再試，依退避續送同編號、內容和順序', async ({ page, context }) => {
  const submissions = []
  let fail = true
  await intercept(context, async ({ route, path, body }) => {
    if (path !== '/api/v2/ops') return false
    submissions.push(body.ops)
    if (fail) {
      fail = false
      await denied(route, 503, 'INTERNAL_ERROR')
    } else {
      await route.fulfill({ json: { server_time: fixed.toISOString(), class_seq: 1,
        receipts: body.ops.map(item => saved(item.op_id, 'committed')) } })
    }
    return true
  })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await expect(head(page)).toHaveAccessibleName('已同步')
  await context.setOffline(true)
  const ids = await fixture(page, 'pending', [changeStatus(), changeStatus(2)])
  await fixture(page, 'patch', ids[0], { status: 'paused', lastCode: 'INTERNAL_ERROR' })
  await context.setOffline(false)
  await expect(head(page)).toHaveAccessibleName('同步暫停')
  const box = await show(page, button(banner(page), '查看'))
  expect(submissions).toEqual([])
  await button(box, '再試一次').dblclick()
  await expect.poll(() => submissions.length).toBe(1)
  await expect(box).toContainText('還沒送成，稍後自動再試')
  expect(submissions[0].map(item => item.op_id)).toEqual(ids)
  const queued = (await fixture(page, 'inspect')).queue
  expect(queued.map(item => item.op_id)).toEqual(ids)
  const nextAttempt = Math.max(...queued.map(item => item.nextAttemptAt))
  expect(nextAttempt).toBeGreaterThan(await page.evaluate(() => Date.now()))
  await page.clock.setFixedTime(new Date(nextAttempt + 1))
  await expect.poll(() => submissions.length).toBe(2)
  expect(submissions[1]).toEqual(submissions[0])
  await expect(box).toContainText('待送 0 筆')
})

for (const settled of ['cancelled', 'committed', 'rejected']) {
  test(`既有失權處理列再試原編號，可保留或結算（${settled}）`, async ({ page, context }) => {
    let allow = false
    const requests = await intercept(context, async ({ route, path, body }) => {
      if (path !== '/api/v2/ops/cancel') return false
      if (!allow) await denied(route, 403, 'CLASS_FORBIDDEN')
      else await route.fulfill({ json: { server_time: fixed.toISOString(),
        receipt: saved(body.op_id, settled, settled === 'rejected' ? 'INSUFFICIENT_BALANCE' : 'OK') } })
      return true
    })
    await boot(page)
    await signIn(page)
    await cardButton(page, active.value.alias).click()
    await expect(head(page)).toHaveAccessibleName('已同步')
    const [id] = await fixture(page, 'records', [{ ...pick(changeStatus(), 'CLASS_FORBIDDEN'),
      reason: 'CANCEL_CLASS_FORBIDDEN', cancelSource: 'teacher' }])
    const box = await show(page)
    const retry = button(box, '再試放棄')
    await expect(button(box, '知道了')).toHaveCount(0)
    await retry.click()
    await expect(box).toContainText('未完成，請再試一次')
    expect((await fixture(page, 'inspect')).attention.map(item => item.op_id)).toEqual([id])
    allow = true
    await retry.click()
    await expect(retry).toHaveCount(0)
    if (settled === 'rejected') {
      await expect(box).toContainText('再試放棄被拒絕：點數不足，這一筆沒有成立')
      await button(box, '知道了').click()
    }
    if (settled === 'committed') await expect(box).toContainText('這一筆其實已經送到並成立')
    await expect(box).toContainText('需要處理 0 則')
    expect(requests.filter(call => call.path === '/api/v2/ops/cancel').map(call => call.body.op_id)).toEqual([id, id])
  })
}

test('備援確實缺少通行碼時才能輸入，成功仍送原編號', async ({ page, context }) => {
  test.skip(process.env.PPT_CONNECTION_RELAY_TEST !== '1', '此案例只在受控備援網址建置執行')
  await intercept(context, async ({ route, path }) => {
    if (path !== '/api/v2/ops') return false
    await route.abort()
    return true
  })
  const { api } = origins()
  const relay = new URL('/test-relay', api)
  relay.protocol = 'https:'
  const received = []
  await context.route(relay.href, async route => {
    const envelope = route.request().postDataJSON()
    const body = JSON.parse(envelope.body_text)
    received.push({ ...envelope, body })
    const response = !envelope.relay_pass ? { v: 1, http_status: 0, gas_error: 'RELAY_FORBIDDEN' } :
      { v: 1, http_status: 200, body_text: JSON.stringify({ server_time: fixed.toISOString(), class_seq: 1,
        receipts: body.ops.map(item => saved(item.op_id, 'committed')) }) }
    await route.fulfill({ status: 200, json: response })
  })
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  const box = await show(page)
  await expect(button(box, '輸入通行碼')).toHaveCount(0)
  const [id] = await fixture(page, 'pending', [changeStatus()])
  await expect(box).toContainText('這台裝置還沒輸入轉送通行碼')
  await button(box, '輸入通行碼').click()
  const prompt = page.getByRole('alertdialog', { name: '輸入通行碼', exact: true })
  await prompt.getByLabel('轉送通行碼', { exact: true }).fill('測試01')
  await button(prompt, '輸入通行碼').click()
  await expect(box).toContainText('待送 0 筆')
  await expect(box).toContainText('連線中，走備援（直連不通）')
  expect(received.map(item => item.body.ops[0].op_id)).toEqual([id, id])
  expect(received.map(item => item.relay_pass)).toEqual([undefined, '測試01'])
})
