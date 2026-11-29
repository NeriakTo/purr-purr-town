import { expect, test } from '@playwright/test'
import { expectCheckinReturn } from './checkin-fixture.js'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const origin = process.env.PPT_BACKEND_ORIGIN
const title = '測試作業' + 'CHECKIN'.repeat(17)
const footer = page => page.locator('.ppt-checkin-result')
const detail = page => page.getByRole('dialog', { name: '點收明細' })
const compact = (page, name = '復原這次點收？') => page.getByRole('alertdialog', { name, exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const viewports = [{ width: 1180, height: 820 }, { width: 1440, height: 900 }, { width: 390, height: 844 }]

test.use({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })
test.skip(!origin, '需要本機受控收據位址')

async function work(page, seed = false, reload = false, titles = [title]) {
  if (reload) await page.reload()
  else await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.checkin))
  if (seed) await page.evaluate(() => window.__pptTest.demoClass.enter())
  else await page.evaluate(scope => window.__pptTest.studentMode.selectClass(scope), DEMO_SCOPE)
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  if (seed) {
    await page.evaluate(async titles => {
      if (titles.length) await window.__pptTest.workPage.seedTodayTasks(titles.map(title => ({ title })))
      await window.__pptTest.board.loadConfirmed({ rows: [], token: 'a'.repeat(64) })
    }, titles)
  }
}

async function finish(page) {
  const body = page.locator('.ppt-today-card__body').filter({ hasText: title })
  await body.click()
  await page.locator(`[data-checkin-student="${studentIdOf(1)}"] .ppt-checkin-card__mark`).click()
  await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
  await expectCheckinReturn(page, body)
  await body.click()
  await expect(footer(page)).toBeVisible()
  return (await page.evaluate(() => window.__pptTest.checkin.handoffs()))[0]
}

async function confirmDialog(page) {
  await button(footer(page), '復原這次點收').click()
  const confirm = button(compact(page), '確認復原')
  await expect(confirm).toBeEnabled()
  return confirm
}

function deferred() {
  let release
  const waiting = new Promise(resolve => { release = resolve })
  return { waiting, release }
}

async function backend(context, mixed, { commitAll = false } = {}) {
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const fixedTime = new Date().toISOString()
  const submitted = []
  const envelopes = []
  const cancelled = []
  const receipts = new Map()
  const retryHeld = deferred()
  const undoHeld = deferred()
  const rows = new Map()
  const rounds = new Map()
  const reads = []
  let registered = 0
  let readOverride
  const stream = []
  const transactions = []
  let seq = 1
  let originals
  let retryArrived = false
  let lostUndo = false
  const defaultResult = { noop: true, transactions: [], effects_added: [], effects_reversed: [] }

  function receipt(op_id, status, code, more) {
    const committed = status === 'committed'
    const output = {
      op_id, status, code, result: defaultResult, changes: [], warnings: [], replayed: false,
      class_seq: committed ? ++seq : null, committed_at: committed ? fixedTime : null, ...more,
    }
    receipts.set(op_id, output)
    return output
  }

  function commitOriginal(op, effects) {
    const { task_id, student_id, status } = op.payload
    const change = { entity: 'submission', key: { task_id, student_id }, rev: 2, prev_rev: 1,
      prev_value: { status: 'pending', assignment_active: true },
      last_op_id: op.op_id, value: { status, assignment_active: true } }
    rows.set(JSON.stringify([task_id, student_id]), change)
    const saved = receipt(op.op_id, 'committed', 'OK', { changes: [change], result: {
      ...defaultResult, noop: false, effects_added: effects, transactions: effects.map(effect => effect.root_transaction_id),
    } })
    stream.push({ op_id: op.op_id, class_seq: seq, type: op.type, payload: op.payload, actor_kind: 'teacher',
      committed_at: fixedTime, client_time: op.client_time })
    transactions.push(...effects.map(effect => ({
      transaction_id: effect.root_transaction_id, class_seq: seq, student_id, kind: 'rule_auto',
      amount: effect.amount, earned_delta: 0, op_id: op.op_id, origin: 'op', reason: '測試扣分',
      effective_at: fixedTime, occurred_at: fixedTime,
    })))
    return saved
  }

  const install = peer => peer.route(`${origin}/api/v2/**`, async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json })
    if (path.endsWith('/read/checkin-round')) {
      reads.push(body)
      if (readOverride) return readOverride(route, body)
      const round = [...rounds.values()].filter(item => item.task_id === body.task_id &&
        (!body.round_id || body.round_id === item.round_id)).sort((a, b) => b.registered_seq - a.registered_seq)[0] ?? null
      return reply({ v: 1, server_time: fixedTime, class_seq: seq, round,
        receipts: (round?.originals ?? []).filter(row => receipts.has(row.op_id))
          .map(({ op_id }) => ({ op_id, receipt: receipts.get(op_id), undo_receipt: null })) })
    }
    if (path.endsWith('/read/classes')) return reply({ server_time: fixedTime, classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const full = path.endsWith('/state')
      const after = body.since_seq ?? 0
      const ledger = transactions.filter(row => row.class_seq > after)
      const operations = stream.filter(row => row.class_seq > after)
      return reply({ server_time: fixedTime, class_id: body.class_id, class_seq: seq,
        rows: [...rows.values()], legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: ledger, next: null }, operations: { items: operations, next: null } }
          : { full: false, since_seq: after, transactions: ledger, operations }),
      })
    }
    if (path.endsWith('/ops/cancel')) {
      const id = body.op_id
      cancelled.push(id)
      return reply({ server_time: fixedTime, receipt: receipts.get(id) ?? receipt(id, 'cancelled', 'OP_CANCELLED') })
    }
    if (!path.endsWith('/ops')) return route.abort()
    envelopes.push(body)
    submitted.push(...body.ops)
    if (body.ops[0].type === 'submission.set_status') {
      const snapshot = body.checkin_round
      if ((mixed || commitAll) && snapshot && !rounds.has(snapshot.round_id)) {
        rounds.set(snapshot.round_id, { ...snapshot, batch_id: body.batch_id, created_by: DEMO_SCOPE.accountId,
          registered_at: fixedTime, registered_seq: ++registered })
      }
      if (commitAll) {
        const results = body.ops.map((op, index) => commitOriginal(op, index ? [] : [
          { event: 'submission.missing', subject_key: op.payload.task_id, amount: -20, root_transaction_id: '測試扣分1' },
        ]))
        return reply({ server_time: fixedTime, receipts: results, class_seq: seq })
      }
      if (!originals) {
        originals = body.ops
        if (mixed) {
          const [first, second, ...rest] = originals
          const results = [
            commitOriginal(first, [{ event: 'submission.missing', subject_key: first.payload.task_id, amount: -20,
              root_transaction_id: '測試原始扣分' }]),
            receipt(second.op_id, 'rejected', 'STALE_STATE', {
              current: { proposal: { confirmation_id: '測試提議', proposed_status: 'late' } },
            }),
            ...rest.map(op => ({ op_id: op.op_id, status: 'retry', code: 'SERVER_BUSY' })),
          ]
          return reply({ server_time: fixedTime, receipts: results, class_seq: seq })
        }
      }
      retryArrived = true
      if (mixed && !receipts.has(body.ops[0].op_id)) commitOriginal(body.ops[0], [])
      await retryHeld.waiting
      return route.abort()
    }
    const results = body.ops.map(op => {
      const target = op.payload.target_op_id
      if (receipts.has(op.op_id)) return { ...receipts.get(op.op_id), replayed: true }
      if (target === originals[0].op_id) {
        const key = JSON.stringify([originals[0].payload.task_id, originals[0].payload.student_id])
        const previous = rows.get(key)
        rows.set(key, { ...previous, rev: 3, value: { ...previous.value, status: 'makeup' } })
        return receipt(op.op_id, 'rejected', 'UNDO_CONFLICT', {
          current: { reason: 'basis_changed', rev: 3, value: { status: 'makeup' } },
        })
      }
      return receipt(op.op_id, 'committed', 'OK', { result: { ...defaultResult,
        undo: { target_op_id: target }, effects_reversed: [{ event: 'daily_quest.complete', effective_amount: 5 }],
      } })
    })
    if (!lostUndo) {
      lostUndo = true
      undoHeld.release()
      return route.abort()
    }
    return reply({ server_time: fixedTime, receipts: results, class_seq: seq })
  })
  await install(context)
  return { submitted, envelopes, cancelled, receipts, retryHeld, undoHeld, stream, transactions, rounds, reads, install,
    setReadOverride: override => { readOverride = override },
    get retryArrived() { return retryArrived } }
}

test('混合一輪存入故障不掉筆，雙分頁、重載與回應遺失各只建立一筆復原', async ({ page, context }, info) => {
  const api = await backend(context, true)
  await work(page, true)
  const handoff = await finish(page)
  const [first, second, raced, ...rest] = handoff.operationIds
  await expect(footer(page)).toContainText('1 筆已成立')
  await expect(footer(page)).toContainText('23 筆待送')
  await button(footer(page), '展開逐筆，1 筆需要處理').click()
  await expect(detail(page)).toContainText('扣分 20（預估）')
  await page.keyboard.press('Escape')
  await expect.poll(() => api.retryArrived).toBe(true)
  const beforeConfirmation = await inspect(page)
  await confirmDialog(page)
  await page.keyboard.press('Escape')
  expect((await inspect(page)).queue).toEqual(beforeConfirmation.queue)
  expect(api.submitted.every(op => op.type === 'submission.set_status')).toBe(true)
  await page.screenshot({ path: info.outputPath('1180-原點收結果.png') })
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value) {
      const request = put.call(this, value)
      if (this.name === 'checkInHistory' && value.restored) {
        IDBObjectStore.prototype.put = put
        request.addEventListener('success', () => this.transaction.abort(), { once: true })
      }
      return request
    }
  })
  await (await confirmDialog(page)).click()
  const failure = compact(page, '沒有存進這台裝置')
  await expect(failure).toBeVisible()
  await page.screenshot({ path: info.outputPath('本機失敗回滾.png') })
  const afterFailure = (await inspect(page)).queue
  expect(afterFailure.map(op => op.op_id)).toEqual([raced, ...rest])
  expect(afterFailure.every(op => op.status === 'sending')).toBe(true)
  await button(failure, '關掉').click()

  const peer = await context.newPage()
  await work(peer)
  const [firstConfirm, secondConfirm] = await Promise.all([confirmDialog(page), confirmDialog(peer)])
  await expect(compact(page)).toContainText('已成立的 1 筆各送一筆復原。')
  await expect(compact(page)).toContainText('還沒送出的 23 筆放棄。')
  await expect(compact(page)).toContainText('1 筆沒有成立，不用復原。')
  await page.screenshot({ path: info.outputPath('1180-混合確認.png') })
  await Promise.all([firstConfirm.evaluate(node => node.click()), secondConfirm.evaluate(node => node.click())])
  await expect.poll(async () => (await inspect(page)).queue.filter(op => op.type === 'op.undo').length).toBe(1)
  expect((await inspect(page)).queue.filter(op => op.status === 'cancelling').map(op => op.op_id)).toEqual([raced, ...rest])
  api.retryHeld.release()
  await api.undoHeld.waiting
  await work(peer, false, true)
  await expect(footer(peer)).toContainText('已放棄沒送出 22')
  await expect.poll(async () => (await inspect(peer)).queue.length, { timeout: 25000 }).toBe(0)
  await expect(footer(peer)).toContainText('已復原 1、已放棄沒送出 22、待送 0、需要處理 2')
  await expect(footer(peer)).toContainText('每日任務獎勵 −5')
  expect(new Set(api.cancelled)).toEqual(new Set([raced, ...rest]))
  const attempts = api.submitted.filter(op => op.type === 'op.undo')
  const targets = new Map([first, raced].map(id => [id, new Set(attempts.filter(op => op.payload.target_op_id === id).map(op => op.op_id))]))
  expect([...targets.values()].map(ids => ids.size)).toEqual([1, 1])
  expect(attempts.every(op => targets.has(op.payload.target_op_id))).toBe(true)
  expect(attempts.length).toBeGreaterThan(2)
  expect(api.submitted.every(op => ['op.undo', 'submission.set_status'].includes(op.type))).toBe(true)
  const snapshot = await inspect(peer)
  expect(snapshot.attention.map(record => record.op_id)).toContain(second)
  await writeFile(info.outputPath('送出與收據.json'), JSON.stringify({ handoff, submitted: api.submitted,
    cancelled: api.cancelled, receipts: [...api.receipts.values()], attention: snapshot.attention }, null, 2))

  const geometry = []
  for (const { width, height } of viewports) {
    await peer.setViewportSize({ width, height })
    geometry.push(await footer(peer).evaluate(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      const buttons = [...node.querySelectorAll('button')].map(button => {
        const { width, height } = button.getBoundingClientRect()
        return { width, height }
      })
      return { viewport: [innerWidth, innerHeight], x, y, width, height, buttons,
        horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
    }))
    await peer.screenshot({ path: info.outputPath(`${width}-混合復原結果.png`) })
  }
  expect(geometry.every(row => row.horizontalOverflow === 0)).toBe(true)
  await writeFile(info.outputPath('三寬量測.json'), JSON.stringify(geometry, null, 2))
  await button(footer(peer), '展開逐筆，2 筆需要處理').click()
  await expect(detail(peer).locator('tbody tr')).toHaveCount(25)
  const row = detail(peer).locator(`[data-checkin-result-op="${first}"]`)
  const blocked = button(row, '怎麼處理')
  await peer.evaluate(async ({ operations, transactions }) => {
    await window.__pptTest.studentMode.writeStream('operations', operations)
    await window.__pptTest.studentMode.writeStream('transactions', transactions)
  }, { operations: api.stream, transactions: api.transactions })
  await blocked.click()
  const box = compact(peer, '這一筆撤不了')
  await expect(box).toContainText(title)
  await expect(box.locator('dd').first()).toHaveText('補交')
  expect(await box.locator('.ppt-undo-blocked__subject').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
  expect(await peer.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  await peer.screenshot({ path: info.outputPath('390-長作業名撤不了.png') })
  await button(box, '關掉').click()
  await expect(blocked).toBeFocused()
  await blocked.click()
  await button(box, '去退扣分').click()
  const transaction = peer.getByRole('dialog').locator('[data-transaction-id="測試原始扣分"]')
  await expect(transaction).toBeFocused()
  await expect(transaction).toContainText('-20')
  await expect(button(transaction, '退回這筆')).toBeEnabled()
  await peer.screenshot({ path: info.outputPath('390-存摺精確落點.png') })
  await peer.keyboard.press('Escape')
  const proposal = detail(peer).locator(`[data-checkin-result-op="${second}"]`)
  await expect(button(proposal, '去待確認')).toBeVisible()
  await expect(button(footer(peer), '復原這次點收')).toHaveCount(0)
})

for (const notCreated of [false, true]) {
  test(`${notCreated ? '未建成班' : '全部待送'}按確認只放棄，25 筆保留在明細`, async ({ page, context }, info) => {
    const api = await backend(context, false)
    await work(page, true)
    const handoff = await finish(page)
    await expect.poll(() => api.retryArrived).toBe(true)
    if (notCreated) await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
    await expect(footer(page)).toContainText('0 筆已成立')
    await expect(footer(page)).toContainText('25 筆待送')
    await expect(button(footer(page), '展開逐筆')).toBeVisible()
    const action = await confirmDialog(page)
    await expect(compact(page)).toContainText('已成立的 0 筆各送一筆復原。')
    await expect(compact(page)).toContainText('還沒送出的 25 筆放棄。')
    await page.screenshot({ path: info.outputPath('全部放棄-確認.png') })
    await action.click()
    await expect.poll(async () => (await inspect(page)).queue.map(op => op.status)).toEqual(Array(25).fill('cancelling'))
    api.retryHeld.release()
    await expect(footer(page)).toContainText('已復原 0、已放棄沒送出 25、待送 0、需要處理 0')
    expect(api.submitted.every(op => op.type === 'submission.set_status')).toBe(true)
    expect(api.cancelled).toEqual(handoff.operationIds)
    await button(footer(page), '展開逐筆').click()
    await expect(detail(page).getByText('已放棄，沒有送出', { exact: true })).toHaveCount(25)
    await page.screenshot({ path: info.outputPath('全部放棄-結果.png') })
    await writeFile(info.outputPath('放棄收據.json'), JSON.stringify({ notCreated, handoff,
      cancelled: api.cancelled, receipts: [...api.receipts.values()] }, null, 2))
  })
}

test('復原結案的作業可開始新一輪', async ({ page, context }) => {
  const api = await backend(context, false)
  await work(page, true)
  await finish(page)
  const body = page.locator('.ppt-today-card__body').filter({ hasText: title })
  await expect(body).toContainText('已點收')
  await expect.poll(() => api.retryArrived).toBe(true)
  await (await confirmDialog(page)).click()
  await expect(footer(page)).toHaveAttribute('aria-label', '復原結果')
  api.retryHeld.release()
  await expect(footer(page)).toContainText('已放棄沒送出 25')
  await button(footer(page), '關掉').click()
  await expect(body).toContainText('待收 25')
  await body.click()
  await expect(page.locator('.ppt-checkin')).toBeVisible()
})

test('另一份作業完成後才收到原輪收據，從更多開原輪並只復原原輪操作', async ({ page, context }) => {
  expect(new URL(origin).origin).toBe('http://127.0.0.1:4410')
  const names = ['測試作業1', '測試作業2']
  const card = name => page.locator('.ppt-today-card').filter({ hasText: name })
  const firstArrived = deferred()
  const releaseFirst = deferred()
  const undoTargets = []
  let seq = 1
  let firstTask
  const serverTime = new Date().toISOString()
  await context.route(`${origin}/api/v2/**`, async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json })
    if (path.endsWith('/read/classes')) return reply({ server_time: serverTime, classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const stream = { items: [], next: null }
      return reply({ server_time: serverTime, class_id: body.class_id, class_seq: seq,
        rows: [], legacy_effects: [], payroll: [], agent_batches: [],
        ...(path.endsWith('/read/state') ? { transactions: stream, operations: stream }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    if (body.ops.some(op => op.payload.task_id === firstTask)) {
      firstArrived.release()
      await releaseFirst.waiting
    }
    const receipts = body.ops.map(op => {
      const target = op.payload.target_op_id
      if (target) undoTargets.push(target)
      return {
        op_id: op.op_id, status: 'committed', code: 'OK', replayed: false, class_seq: ++seq,
        committed_at: serverTime, changes: [], warnings: [], result: {
          noop: true, transactions: [], effects_added: [], effects_reversed: [],
          ...(target ? { undo: { target_op_id: target } } : {}),
        },
      }
    })
    return reply({ server_time: serverTime, class_seq: seq, receipts })
  })
  await work(page, true, false, names)
  firstTask = await card(names[0]).getAttribute('data-ppt-task')
  for (const name of names) {
    const body = card(name).locator('.ppt-today-card__body')
    await body.click()
    await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
    await expectCheckinReturn(page, body)
    await body.click()
    await expect(footer(page)).toContainText(name)
    await expect(footer(page)).toContainText('25 筆待送')
  }
  const [first, second] = await page.evaluate(() => window.__pptTest.checkin.handoffs())
  await firstArrived.waiting
  releaseFirst.release()
  await expect(footer(page)).toContainText('25 筆已成立')
  await expect(footer(page)).toContainText(names[1])
  await button(card(names[0]), '更多').click()
  await page.getByRole('menuitem', { name: '上次點收結果' }).click()
  await expect(footer(page)).toHaveCount(1)
  await expect(footer(page)).toContainText(names[0])
  await expect(footer(page)).toContainText('25 筆已成立')
  await button(footer(page), '展開逐筆').click()
  await expect(detail(page).locator('tbody tr')).toHaveCount(25)
  expect(new Set(await detail(page).locator('tbody tr').evaluateAll(rows =>
    rows.map(row => row.dataset.checkinResultOp)))).toEqual(new Set(first.operationIds))
  await page.keyboard.press('Escape')
  await (await confirmDialog(page)).click()
  await expect(footer(page)).toContainText('已復原 25')
  expect(undoTargets.slice().sort()).toEqual(first.operationIds.slice().sort())
  await button(card(names[1]), '更多').click()
  await page.getByRole('menuitem', { name: '上次點收結果' }).click()
  await expect(footer(page)).toContainText(names[1])
  await expect(footer(page)).toContainText('25 筆已成立')
  await button(footer(page), '展開逐筆').click()
  await expect(detail(page).locator('tbody tr')).toHaveCount(25)
  expect(new Set(await detail(page).locator('tbody tr').evaluateAll(rows =>
    rows.map(row => row.dataset.checkinResultOp)))).toEqual(new Set(second.operationIds))
})


test('點收畫面送出的原筆名單、順序和快照一致', async ({ page, context }) => {
  const api = await backend(context, false)
  try {
    await work(page, true)
    const handoff = await finish(page)
    await expect.poll(() => api.envelopes.length).toBeGreaterThan(0)
    const [body] = api.envelopes
    expect(body.ops.map(op => op.op_id)).toEqual(handoff.operationIds)
    expect(body.ops.map(op => op.payload.student_id)).toEqual(handoff.studentIds)
    expect(body.checkin_round).toMatchObject({
      v: 1, round_id: handoff.operationIds[0], task_id: handoff.taskId, title, skipped: [],
      originals: body.ops.map(({ op_id, payload }) => ({
        op_id, student_id: payload.student_id, mark: payload.status, automatic: payload.only_if_no_proposal ?? false,
        before: 'pending', name: expect.any(String), seat: expect.any(Number),
      })),
    })
  } finally {
    api.retryHeld.release()
  }
})

const taskBody = (page, title) => page.locator('.ppt-today-card__body').filter({ hasText: title })
const drafts = page => page.evaluate(() => window.__pptTest.checkin.drafts())
const seedTasks = (page, tasks) => page.evaluate(tasks => window.__pptTest.workPage.seedTodayTasks(tasks), tasks)
const confirmed = (page, rows) => page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows), rows)

async function openPeer(browser, api, rows) {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })
  await api.install(context)
  const page = await context.newPage()
  await work(page, true, false, [])
  await confirmed(page, rows)
  return { context, page }
}

for (const partial of [false, true]) {
  test(`另一台開來源機${partial ? '部分送達' : '同步完成'}的原輪，查看維持草稿與送出數`, async ({ page, context, browser }) => {
    const api = await backend(context, partial, { commitAll: !partial })
    await work(page, true, false, [])
    const { tasks, submissions } = await seedTasks(page, [{ title: '測試作業1' }])
    const taskId = tasks[0].key.task_id
    await confirmed(page, [{
      entity: 'confirmation', key: { confirmation_id: '測試提議1' }, rev: 1,
      value: { task_id: taskId, student_id: studentIdOf(25), kind: 'leader_proposal', status: 'pending', proposed_status: 'late' },
    }])
    await taskBody(page, '測試作業1').click()
    await page.locator(`[data-checkin-student="${studentIdOf(1)}"] .ppt-checkin-card__mark`).click()
    await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
    await expect.poll(() => api.rounds.size).toBe(1)
    if (!partial) await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
    const raw = [...api.rounds.values()][0]
    expect(raw.skipped).toHaveLength(1)
    // 乙機可能已由班級同步取得後續護照修正。這裡讓可標人數為零，獨立驗證開原輪。
    const peer = await openPeer(browser, api, [...tasks, ...submissions.map(row => ({
      ...row, rev: 9, value: { ...row.value, status: 'on_time' },
    }))])
    try {
      const before = await drafts(peer.page)
      await taskBody(peer.page, '測試作業1').click()
      await expect(peer.page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', raw.round_id)
      await expect(footer(peer.page)).toContainText(partial ? '1 筆已成立' : '24 筆已成立')
      await expect(footer(peer.page)).toContainText('0 筆待送')
      await expect(button(footer(peer.page), '復原這次點收')).toHaveCount(0)
      await footer(peer.page).getByRole('button', { name: '展開逐筆', exact: false }).click()
      const first = detail(peer.page).locator(`[data-checkin-result-op="${raw.round_id}"]`)
      await expect(first).toContainText('待收')
      await expect(first).toContainText('−20')
      await expect(detail(peer.page)).toContainText('學生點收待確認')
      await expect(detail(peer.page).getByText('尚未確認', { exact: true })).toHaveCount(partial ? 22 : 0)
      await expect(button(detail(peer.page), '復原這次點收')).toHaveCount(0)
      expect(await drafts(peer.page)).toEqual(before)
      expect((await inspect(peer.page)).queue).toEqual([])
    } finally {
      await peer.context.close()
    }
  })
}

for (const [name, status, error] of [
  ['查無原輪', 200, null],
  ['舊版路由', 404, { message: 'Route POST:/api/v2/read/checkin-round not found', error: 'Not Found', statusCode: 404 }],
  ['作業查無', 404, { error: { code: 'NOT_FOUND' } }],
]) {
  test(`${name}退回逐人現況，關掉後回到原作業卡`, async ({ page, context }) => {
    const api = await backend(context, false)
    if (error) api.setReadOverride(route => route.fulfill({ status, json: error }))
    await work(page, true, false, [])
    await seedTasks(page, [{ title: '測試作業1', counts: { on_time: 21, late: 1, missing: 1, leave: 1, exempt: 1 } }])
    const card = taskBody(page, '測試作業1')
    await card.click()
    const plaza = page.locator('.ppt-plaza')
    await expect(plaza).toContainText('現況｜測試作業1')
    await expect(plaza.locator('[data-result-status="miss"]')).toHaveCount(1)
    await expect(footer(page)).toHaveCount(0)
    await button(plaza, '關掉').click()
    await expect(card).toBeFocused()
    expect(api.reads).toHaveLength(1)
    expect(await drafts(page)).toEqual([])
    expect(api.submitted).toEqual([])
  })
}
