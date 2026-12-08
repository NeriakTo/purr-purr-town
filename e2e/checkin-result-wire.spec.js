import { revealWorkFunctions } from './work-menu-fixture.js'
import { expect, test } from '@playwright/test'
import { expectCheckinReturn } from './checkin-fixture.js'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { loginButton, readLogin, renewedToken, response, signIn, storage, teacher } from './teacher-entry-fixture.js'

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

async function finish(page, taskTitle = title) {
  const body = page.locator('.ppt-today-card__body').filter({ hasText: taskTitle })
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

async function backend(context, mixed, {
  commitAll = false, roundReads = false, roundUndo = false, commitOnRetry = true,
} = {}) {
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
  const undos = new Map()
  const ineligible = new Map()
  const reads = []
  let registered = 0
  let readOverride
  let beforeUndo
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
      if (!roundReads) return route.abort()
      reads.push(body)
      if (readOverride) return readOverride(route, body)
      const round = [...rounds.values()].filter(item => item.task_id === body.task_id &&
        (!body.round_id || body.round_id === item.round_id)).sort((a, b) => b.registered_seq - a.registered_seq)[0] ?? null
      return reply({ v: 1, server_time: fixedTime, class_seq: seq, round,
        receipts: (round?.originals ?? []).filter(row => receipts.has(row.op_id))
          .map(({ op_id }) => ({ op_id, receipt: receipts.get(op_id), undo_receipt: undos.get(op_id) ?? null })),
        ...(roundUndo && round && { undo_eligibility: round.originals.map(({ op_id }) => ({ op_id,
          code: undos.has(op_id) ? 'ALREADY_UNDONE' : ineligible.get(op_id) ??
            ({ committed: 'OK' })[receipts.get(op_id)?.status] ?? 'NOT_FOUND',
        })) }) })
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
              current: { rev: 2, value: { status: 'late', assignment_active: true } },
            }),
            ...rest.map(op => ({ op_id: op.op_id, status: 'retry', code: 'SERVER_BUSY' })),
          ]
          return reply({ server_time: fixedTime, receipts: results, class_seq: seq })
        }
      }
      retryArrived = true
      if (mixed && commitOnRetry && !receipts.has(body.ops[0].op_id)) commitOriginal(body.ops[0], [])
      await retryHeld.waiting
      return route.abort()
    }
    if (beforeUndo) await beforeUndo(peer, body)
    const results = body.ops.map(op => {
      const target = op.payload.target_op_id
      if (receipts.has(op.op_id)) return { ...receipts.get(op.op_id), replayed: true }
      if (roundUndo) {
        if (undos.has(target)) return receipt(op.op_id, 'rejected', 'ALREADY_UNDONE')
        const failure = ineligible.get(target)
        if (failure) return receipt(op.op_id, 'rejected', failure, {
          current: { reason: 'basis_changed', rev: 10, value: { status: 'makeup' } },
        })
        const original = receipts.get(target)
        if (!original) return receipt(op.op_id, 'rejected', 'NOT_FOUND')
        const saved = receipt(op.op_id, 'committed', 'OK', { result: { ...defaultResult,
          undo: { target_op_id: target }, effects_reversed: original.result.effects_added.map(effect => ({
            ...effect, effective_amount: effect.amount,
          })),
        } })
        undos.set(target, saved)
        stream.push({ op_id: op.op_id, class_seq: seq, type: op.type, payload: op.payload, actor_kind: 'teacher',
          committed_at: fixedTime, client_time: op.client_time })
        return saved
      }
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
    undos, ineligible,
    setReadOverride: override => { readOverride = override },
    setBeforeUndo: hook => { beforeUndo = hook },
    get retryArrived() { return retryArrived } }
}

test('混合一輪存入故障不掉筆，雙分頁、重載與回應遺失各只建立一筆復原', async ({ page, context }, info) => {
  const api = await backend(context, true)
  await work(page, true)
  const handoff = await finish(page)
  const [first, second, raced, ...rest] = handoff.operationIds
  await expect(footer(page)).toContainText('1 筆已成立')
  await expect(footer(page)).toContainText('23 筆待送')
  await expect(footer(page)).toContainText('1 筆沒送成')
  await button(footer(page), '展開逐筆').click()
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
  await expect(footer(peer)).toContainText('已復原 1、已放棄沒送出 22、待送 0、需要處理 1、1 筆沒送成')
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
  await button(footer(peer), '展開逐筆，1 筆需要處理').click()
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
  const rejectedRow = detail(peer).locator(`[data-checkin-result-op="${second}"]`)
  await expect(rejectedRow).toContainText('資料已更新')
  await expect(button(rejectedRow, '去待確認')).toHaveCount(0)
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
    await expect(footer(page)).toContainText('已復原 0、已放棄沒送出 25、待送 0')
    await expect(footer(page)).not.toContainText('需要處理')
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
  expect(new URL(origin).origin).toBe(readE2eSettings(process.env).webOrigin)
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

function historySize(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('ppt-revamp')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('checkInHistory')
      const count = transaction.objectStore('checkInHistory').count()
      transaction.oncomplete = () => { db.close(); resolve(count.result) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
    }
  }))
}

async function openPeer(browser, api, rows, at) {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })
  await api.install(context)
  const page = await context.newPage()
  if (at) await page.clock.setFixedTime(at)
  await work(page, true, false, [])
  await confirmed(page, rows)
  return { context, page }
}

for (const partial of [false, true]) {
  test(`另一台開來源機${partial ? '部分送達' : '同步完成'}的原輪，查看維持草稿與送出數`, async ({ page, context, browser }, info) => {
    const api = await backend(context, partial, { commitAll: !partial, roundReads: true, roundUndo: true })
    if (!partial) await page.clock.setFixedTime(new Date('2026-11-28T04:00:00Z'))
    await work(page, true, false, [])
    const { tasks, submissions } = await seedTasks(page, [{ title: '測試作業1' }])
    const taskId = tasks[0].key.task_id
    await taskBody(page, '測試作業1').click()
    await confirmed(page, [{ ...submissions[24], rev: 2, value: { status: 'late', assignment_active: true } }])
    await expect(page.locator(`[data-checkin-student="${studentIdOf(25)}"]`)).toContainText('遲交')
    await page.locator(`[data-checkin-student="${studentIdOf(1)}"] .ppt-checkin-card__mark`).click()
    await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
    await expect.poll(() => api.rounds.size).toBe(1)
    if (!partial) await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
    const raw = [...api.rounds.values()][0]
    if (partial) api.ineligible.set(raw.round_id, 'UNDO_CONFLICT')
    expect(raw.skipped).toHaveLength(1)
    // 乙機可能已由班級同步取得後續護照修正。這裡讓可標人數為零，獨立驗證開原輪。
    const peer = await openPeer(browser, api, [...tasks, ...submissions.map(row => ({
      ...row, rev: 9, value: { ...row.value, status: 'on_time' },
    }))], partial ? undefined : new Date('2026-11-29T04:00:00Z'))
    const sent = []
    peer.page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/v2/ops')) sent.push(request.url())
    })
    try {
      const before = await drafts(peer.page)
      expect(await historySize(peer.page)).toBe(0)
      if (!partial) {
        const calendar = peer.page.locator('.ppt-journal__title button')
        await calendar.click()
        await peer.page.locator('[data-date="2026-11-28"]').click()
        await calendar.click()
      }
      await taskBody(peer.page, '測試作業1').click()
      await expect(peer.page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', raw.round_id)
      await expect(footer(peer.page)).toContainText(partial ? '1 筆已成立' : '24 筆已成立')
      await expect(footer(peer.page)).toContainText('0 筆待送')
      await expect(button(footer(peer.page), '復原這次點收')).toHaveCount(partial ? 0 : 1)
      await footer(peer.page).getByRole('button', { name: '展開逐筆', exact: false }).click()
      const first = detail(peer.page).locator(`[data-checkin-result-op="${raw.round_id}"]`)
      await expect(first).toContainText('待收')
      await expect(first).toContainText('−20')
      await expect(detail(peer.page)).toContainText('點收時已被別處修改')
      await expect(detail(peer.page).getByText('尚未確認', { exact: true })).toHaveCount(partial ? 22 : 0)
      await expect(button(detail(peer.page), '復原這次點收')).toHaveCount(partial ? 0 : 1)
      if (partial) {
        await expect(footer(peer.page)).toContainText('22 筆尚未確認')
        await expect(detail(peer.page).locator('.ppt-checkin-result-detail__context')).not.toContainText('送出')
        await capture(peer.page, info, '原輪', async () => {
          await detail(peer.page).getByText('尚未確認', { exact: true }).first().scrollIntoViewIfNeeded()
        })
      } else {
        await peer.page.keyboard.press('Escape')
        const student = peer.page.locator(`.ppt-plaza [data-ppt-student="${studentIdOf(1)}"]`)
        await student.click()
        await expect(peer.page.locator('.ppt-passport')).toHaveAttribute('data-checkin-task', taskId)
        await peer.page.keyboard.press('Escape')
        await button(footer(peer.page), '關掉').click()
        const task = peer.page.locator(`[data-ppt-task="${taskId}"]`)
        await button(task, '更多').click()
        await peer.page.getByRole('menuitem', { name: '上次點收結果' }).click()
        await expect(peer.page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', raw.round_id)
        expect(api.reads.filter(read => read.task_id === taskId && !read.round_id)).toHaveLength(2)
      }
      expect(await drafts(peer.page)).toEqual(before)
      expect((await inspect(peer.page)).queue).toEqual([])
      expect(await historySize(peer.page)).toBe(0)
      expect(sent).toEqual([])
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
  test(`${name}退回逐人現況，關掉後回到原作業卡`, async ({ page, context }, info) => {
    const api = await backend(context, false, { roundReads: true })
    if (error) api.setReadOverride(route => route.fulfill({ status, json: error }))
    await work(page, true, false, [])
    const { tasks: [task], submissions } = await seedTasks(page, [{ title: '測試作業1', counts: { on_time: 25 } }])
    const statuses = new Map([[5, 'missing'], [8, 'late'], [10, 'missing'], [13, 'leave'], [15, 'exempt']])
    await confirmed(page, [...statuses].map(([seat, status]) => {
      const row = submissions.find(row => row.key.student_id === studentIdOf(seat))
      return { ...row, rev: 2, value: { ...row.value, status } }
    }))
    const card = taskBody(page, '測試作業1')
    await card.click()
    const plaza = page.locator('.ppt-plaza')
    await expect(plaza).toContainText('現況｜測試作業1')
    await expect(plaza.locator('[data-result-status="miss"]')).toHaveCount(2)
    await expect(footer(page)).toHaveCount(0)
    if (!error) {
      await capture(page, info, 'E1', () => alignPlaza(page))
      await plaza.locator(`[data-ppt-student="${studentIdOf(5)}"]`).click()
      await expect(page.locator('.ppt-passport')).toHaveAttribute('data-checkin-task', task.key.task_id)
      await page.keyboard.press('Escape')
    }
    await button(plaza, '關掉').click()
    await expect(card).toBeFocused()
    expect(api.reads).toHaveLength(1)
    expect(await drafts(page)).toEqual([])
    expect(api.submitted).toEqual([])
  })
}

const roundBackend = context => backend(context, false, { roundReads: true })
const overview = page => page.locator('.ppt-plaza[data-task-overview]')
const alignPlaza = page => page.locator('.ppt-plaza').evaluate(node => {
  if (innerWidth < 610) node.scrollIntoView({ block: 'start' })
  else window.scrollTo(0, 0)
})

async function capture(page, info, name, prepare) {
  for (const { width, height } of [viewports[0], viewports[2]]) {
    await page.setViewportSize({ width, height })
    await prepare()
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), animations: 'disabled' })
    if (width !== 1180) continue
    const measurement = await page.evaluate(() => {
      function count(root) {
        if (!root) return 0
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        let total = 0
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (!node.parentElement.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue
          for (const match of node.data.matchAll(/\p{Script=Han}/gu)) {
            range.setStart(node, match.index)
            range.setEnd(node, match.index + match[0].length)
            const rect = range.getBoundingClientRect()
            if (rect.x < 0 || rect.y < 0 || rect.right > innerWidth || rect.bottom > innerHeight || !rect.width) continue
            const front = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)
            if (node.parentElement.contains(front)) total++
          }
        }
        return total
      }
      return { full: count(document.body), work: count(document.querySelector('.ppt-work-page')),
        plaza: count(document.querySelector('.ppt-plaza')),
        detail: count(document.querySelector('.ppt-checkin-result-detail')) }
    })
    await writeFile(info.outputPath(`${name}-首屏.json`), JSON.stringify(measurement))
  }
  await page.setViewportSize(viewports[0])
}

test('現況僅標同作業同學生的本機待送投影', async ({ page, context }, info) => {
  const api = await roundBackend(context)
  await work(page, true, false, [])
  const { tasks } = await seedTasks(page, [
    { title: '測試作業1', counts: { on_time: 25 } }, { title: '測試作業2', counts: { on_time: 25 } },
  ])
  await context.setOffline(true)
  await page.evaluate(async ({ tasks, first, second }) => {
    await window.__pptTest.workPage.setSubmissionStatus({ taskId: tasks[0].key.task_id, studentId: first, status: 'missing' })
    await window.__pptTest.workPage.setSubmissionStatus({ taskId: tasks[1].key.task_id, studentId: second, status: 'late' })
  }, { tasks, first: studentIdOf(1), second: studentIdOf(2) })
  const before = await inspect(page)
  await taskBody(page, '測試作業1').click()
  await expect(overview(page)).toBeVisible()
  await expect(overview(page).locator('[title="待送"]')).toHaveCount(1)
  await expect(overview(page).locator(`[data-ppt-student="${studentIdOf(1)}"]`)).toHaveAccessibleName(/缺交，待送/)
  await expect(overview(page).locator(`[data-ppt-student="${studentIdOf(2)}"]`)).toHaveAccessibleName(/準時，開村民護照/)
  await capture(page, info, 'E2', () => alignPlaza(page))
  expect(await drafts(page)).toEqual([])
  expect((await inspect(page)).queue).toEqual(before.queue)
  expect(api.submitted).toEqual([])
})

test('離線缺逐人資料，重試回來後顯示狀態且不開草稿', async ({ page, context }, info) => {
  const api = await roundBackend(context)
  await work(page, true, false, [])
  const { tasks, students } = await seedTasks(page, [{ title: '測試作業1', counts: { none: 25 } }])
  await context.setOffline(true)
  await taskBody(page, '測試作業1').click()
  await expect(overview(page)).toContainText('離線，讀不到作業狀態。')
  await expect(overview(page).locator('.ppt-plaza-card')).toHaveCount(0)
  await capture(page, info, 'E4', () => alignPlaza(page))
  await button(overview(page), '重試').click()
  await expect(button(overview(page), '重試')).toBeVisible()
  expect(api.reads).toEqual([])
  await context.setOffline(false)
  await button(overview(page), '重試').click()
  await expect.poll(() => api.reads.length).toBe(1)
  await confirmed(page, students.map(student => ({
    entity: 'submission', key: { task_id: tasks[0].key.task_id, student_id: student.key.student_id },
    rev: 1, value: { assignment_active: true, status: 'late' },
  })))
  await expect(overview(page).locator('[data-result-status="late"]')).toHaveCount(25)
  expect(await drafts(page)).toEqual([])
  expect(api.submitted).toEqual([])
})

for (const mode of ['線上', '離線', '示範站']) {
  test(`${mode}的首次點收可直接標記，無輪次請求`, async ({ page, context, browser }) => {
    const api = await roundBackend(context)
    const requested = []
    page.on('request', request => {
      if (request.url().endsWith('/read/checkin-round')) requested.push(request.url())
    })
    if (mode === '示範站') {
      await page.goto('./?demo=1')
      await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
      await page.evaluate(() => window.__pptTest.shell.navigate('work'))
    } else {
      await work(page, true, false, [])
    }
    const { tasks, submissions } = await seedTasks(page, [{ title: '測試作業1' }])
    if (mode === '離線') {
      // 生效中的受控路由可接到離線 Chrome 的呼叫，所以另外隔離甲機的操作入口。
      await context.route(`${origin}/api/v2/ops`, route => route.abort('internetdisconnected'))
      await context.setOffline(true)
    }
    await taskBody(page, '測試作業1').click()
    await expect(page.getByRole('heading', { name: '點收：測試作業1' })).toBeFocused()
    await page.locator(`[data-checkin-student="${studentIdOf(1)}"] .ppt-checkin-card__mark`).click()
    await expect.poll(async () => (await drafts(page))[0]?.marks.length).toBe(1)
    expect(requested).toEqual([])
    expect(api.submitted).toEqual([])
    if (mode === '離線') {
      await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
      await expectCheckinReturn(page, taskBody(page, '測試作業1'))
      await expect.poll(async () => (await inspect(page)).queue.length).toBe(25)
      expect(api.rounds.size).toBe(0)
      const peer = await openPeer(browser, api, [...tasks, ...submissions])
      try {
        expect(await historySize(peer.page)).toBe(0)
        await taskBody(peer.page, '測試作業1').click()
        await expect(peer.page.getByRole('heading', { name: '點收：測試作業1' })).toBeFocused()
        expect(api.reads).toEqual([])
        expect(api.submitted).toEqual([])
      } finally {
        await peer.context.close()
      }
    }
  })
}

test('示範站全班無人可標時可看逐人現況', async ({ page, context }) => {
  const api = await roundBackend(context)
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await seedTasks(page, [{ title: '測試作業1', counts: { on_time: 25 } }])
  await taskBody(page, '測試作業1').click()
  await expect(overview(page).locator('[data-result-status="ok"]')).toHaveCount(25)
  expect(api.reads).toHaveLength(0)
  expect(await drafts(page)).toEqual([])
})

test('路由等到直連逾時退回本機現況，等待只標忙碌', async ({ page, context }) => {
  const api = await roundBackend(context)
  const held = deferred()
  api.setReadOverride(async route => {
    await held.waiting
    await route.abort().catch(() => {})
  })
  try {
    await work(page, true, false, [])
    await seedTasks(page, [{ title: '測試作業1', counts: { on_time: 25 } }])
    const card = taskBody(page, '測試作業1')
    await card.click()
    await expect(card).toHaveAttribute('aria-busy', 'true')
    await expect(overview(page)).toHaveCount(0)
    await expect(overview(page).locator('[data-result-status="ok"]')).toHaveCount(25, { timeout: 12000 })
    await expect(card).not.toHaveAttribute('aria-busy', 'true')
    expect(api.reads).toHaveLength(1)
    expect(await drafts(page)).toEqual([])
  } finally {
    held.release()
  }
})

function addRemoteRound(api, task, registeredSeq, { status = 'missing', deviceHour = 8, withReceipt = true } = {}) {
  const opId = randomUUID()
  const time = `${task.value.due_on}T${String(deviceHour).padStart(2, '0')}:00:00.000Z`
  const round = {
    v: 1, round_id: opId, task_id: task.key.task_id, title: task.value.title, view_date: task.value.due_on,
    device_created_at: time, registered_at: time, registered_seq: registeredSeq,
    created_by: DEMO_SCOPE.accountId, batch_id: null, skipped: [],
    originals: [{ op_id: opId, student_id: studentIdOf(1), name: '測試01', seat: 1, mark: status,
      before: 'pending', automatic: false, estimated_deduction: 10 }],
  }
  const receipt = { op_id: opId, status: 'committed', code: 'OK', class_seq: registeredSeq, committed_at: time,
    result: { effects_added: [], effects_reversed: [] } }
  api.rounds.set(round.round_id, round)
  if (withReceipt) api.receipts.set(round.round_id, receipt)
  return { round, receipt }
}

test('E4 查詢失敗後重試，取回較晚登錄的輪且逐筆固定 ID 補收據', async ({ page, context }) => {
  const api = await roundBackend(context)
  await work(page, true, false, [])
  const { tasks: [task] } = await seedTasks(page, [{ title: '測試作業1', counts: { none: 25 } }])
  const card = taskBody(page, '測試作業1')
  api.setReadOverride(route => route.fulfill({ status: 503, json: { error: { code: 'SERVER_BUSY' } } }))
  await card.click()
  await expect(button(overview(page), '重試')).toBeVisible()
  api.setReadOverride(null)
  const { round: old } = addRemoteRound(api, task, 1, { deviceHour: 9 })
  const { round: latest, receipt } = addRemoteRound(api, task, 2, { deviceHour: 7, withReceipt: false })
  await button(overview(page), '重試').click()
  await expect(page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', latest.round_id)
  await expect(footer(page)).toContainText('1 筆尚未確認')
  const { round: newest } = addRemoteRound(api, task, 3, { deviceHour: 6 })
  await button(footer(page), '展開逐筆').click()
  await expect(detail(page).getByText('尚未確認', { exact: true })).toBeVisible()
  api.receipts.set(latest.round_id, receipt)
  await confirmed(page, [task])
  await expect(detail(page).getByText('已成立', { exact: true })).toBeVisible()
  expect(api.reads.some(body => body.round_id === latest.round_id)).toBe(true)
  api.receipts.delete(latest.round_id)
  await confirmed(page, [task])
  await expect.poll(() => api.reads.filter(body => body.round_id === latest.round_id).length).toBeGreaterThanOrEqual(2)
  await expect(detail(page).getByText('已成立', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', latest.round_id)
  await card.click()
  await expect(page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', newest.round_id)
  expect(api.reads.some(body => body.round_id === old.round_id)).toBe(false)
  expect(await drafts(page)).toEqual([])
  expect(api.submitted).toEqual([])
})

test('更晚的本機草稿優先，查看入口不查後端也不替換草稿', async ({ page, context }) => {
  const api = await roundBackend(context)
  await work(page, true, false, [])
  const { tasks: [task] } = await seedTasks(page, [{ title: '測試作業1' }])
  addRemoteRound(api, task, 1)
  const card = taskBody(page, '測試作業1')
  await card.click()
  await page.locator(`[data-checkin-student="${studentIdOf(1)}"] .ppt-checkin-card__mark`).click()
  await expect.poll(async () => (await drafts(page))[0]?.marks.length).toBe(1)
  await button(page, '離開').click()
  await expect(card).toBeFocused()
  const before = await drafts(page)
  await card.click()
  await expect(page.locator(`[data-checkin-student="${studentIdOf(1)}"]`)).toHaveAttribute('data-marked', 'true')
  expect(await drafts(page)).toEqual(before)
  expect(api.reads).toEqual([])
})

for (const action of ['換作業', '換日', '換班', '離頁', '登出']) {
  test(`查詢期間${action}會中止舊請求，晚到原輪不得重新打開`, async ({ page, context }) => {
    const api = await roundBackend(context)
    await work(page, true, false, [])
    const { tasks } = await seedTasks(page, [
      { title: '測試作業1', counts: { on_time: 25 } }, { title: '測試作業2', counts: { on_time: 25 } },
    ])
    const { round } = addRemoteRound(api, tasks[0], 1)
    const held = deferred()
    api.setReadOverride(async (route, body) => {
      const first = body.task_id === round.task_id
      if (first) await held.waiting
      await route.fulfill({ json: {
        v: 1, server_time: round.registered_at, class_seq: 1, round: first ? round : null, receipts: [],
      } }).catch(() => {})
    })
    const failed = page.waitForEvent('requestfailed', {
      predicate: request => request.url().endsWith('/read/checkin-round') && request.postDataJSON().task_id === round.task_id,
    })
    try {
      const first = taskBody(page, '測試作業1')
      await first.click()
      await expect(first).toHaveAttribute('aria-busy', 'true')
      await expect.poll(() => api.reads.length).toBe(1)
      if (action === '換作業') {
        await taskBody(page, '測試作業2').click()
        await expect(overview(page)).toContainText('現況｜測試作業2')
      } else if (action === '換日') {
        await button(page, '展開月曆').click()
        const calendar = page.getByRole('dialog', { name: '月曆' })
        const day = new Date(Date.parse(round.view_date + 'T12:00:00Z') - 86_400_000).toISOString().slice(0, 10)
        if (day.slice(0, 7) !== round.view_date.slice(0, 7)) await button(calendar, '上個月').click()
        await calendar.locator(`[data-date="${day}"]`).click()
        await expect(first).toHaveCount(0)
      } else if (action === '換班') {
        await page.evaluate(() => window.__pptTest.shell.switchClass())
        await expect(first).toHaveCount(0)
      } else if (action === '離頁') {
        await page.evaluate(() => window.__pptTest.shell.navigate('map'))
        await expect(first).toHaveCount(0)
      } else {
        await page.evaluate(() => window.__pptTest.shell.signOut())
        await expect(first).toHaveCount(0)
      }
      const stopped = await failed
      expect(stopped.failure().errorText).toContain('ERR_ABORTED')
      held.release()
      await expect(page.locator('.ppt-plaza[data-checkin-round]')).toHaveCount(0)
      await expect(footer(page)).toHaveCount(0)
      expect(api.submitted).toEqual([])
      if (action === '換作業') expect(await drafts(page)).toEqual([])
    } finally {
      held.release()
    }
  })
}

test('來源機先開未確認的本機輪，查明登錄後下次選卡才改開較新輪', async ({ page, context }) => {
  const api = await backend(context, false, { commitAll: true, roundReads: true })
  await work(page, true, false, [])
  const { tasks: [task] } = await seedTasks(page, [{ title: '測試作業1' }])
  const card = taskBody(page, '測試作業1')
  await card.click()
  await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
  await expectCheckinReturn(page, card)
  await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
  const [source] = api.rounds.values()
  api.rounds.delete(source.round_id)
  const { round: later } = addRemoteRound(api, task, 2, { deviceHour: 7 })
  await card.click()
  await expect(page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', source.round_id)
  await expect.poll(() => api.reads.filter(body => body.round_id === source.round_id).length).toBe(1)
  await expect(button(footer(page), '復原這次點收')).toBeVisible()
  api.rounds.set(source.round_id, source)
  const verified = page.waitForResponse(response => response.url().endsWith('/read/checkin-round') &&
    response.request().postDataJSON().round_id === source.round_id)
  await card.click()
  await (await verified).finished()
  await expect(page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', source.round_id)
  await card.click()
  await expect(page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', later.round_id)
  await expect(button(footer(page), '復原這次點收')).toHaveCount(0)
  expect(await drafts(page)).toEqual([])
  expect(api.envelopes).toHaveLength(1)
})

test('點收讀取遇工作階段失效，沿登入流程清掉遠端結果', async ({ page, context }) => {
  const api = await roundBackend(context)
  await work(page, true, false, [])
  const { tasks: [task] } = await seedTasks(page, [{ title: '測試作業1', counts: { on_time: 25 } }])
  addRemoteRound(api, task, 1)
  const card = taskBody(page, '測試作業1')
  await card.click()
  await expect(footer(page)).toBeVisible()
  const expired = { status: 401, json: { error: { code: 'AUTH_EXPIRED' } } }
  await context.route(`${origin}/api/v2/auth/session`, route => route.fulfill(expired))
  api.setReadOverride(route => route.fulfill(expired))
  await card.click()
  await expect(footer(page)).toHaveCount(0)
  await expect(page.locator('.ppt-banners').getByText('重新登入', { exact: true })).toBeVisible()
  await card.click()
  await expect(overview(page)).toHaveCount(0)
  expect(api.reads).toHaveLength(2)
  expect(await drafts(page)).toEqual([])
  expect(api.submitted).toEqual([])
})

async function openPartialUndo(peer, originPage, api, browser) {
  await work(originPage, true, false, [])
  const { tasks, submissions } = await seedTasks(originPage, [{ title: '測試作業1' }])
  await taskBody(originPage, '測試作業1').click()
  await originPage.locator(`[data-checkin-student="${studentIdOf(1)}"] .ppt-checkin-card__mark`).click()
  await button(originPage.locator('.ppt-checkin-footer'), '完成點收').click()
  await expect.poll(() => api.rounds.size).toBe(1)
  const [round] = api.rounds.values()
  const opened = await openPeer(browser, api, [...tasks, ...submissions.map(row => ({
    ...row, rev: 9, value: { ...row.value, status: 'on_time' },
  }))])
  Object.assign(peer, opened)
  await taskBody(peer.page, '測試作業1').click()
  await expect(peer.page.locator('.ppt-plaza')).toHaveAttribute('data-checkin-round', round.round_id)
  expect(await historySize(peer.page)).toBe(0)
  return round
}

test('乙機只復原有資格的已成立原筆，回應遺失後重載看見實額', async ({ page, context, browser }, info) => {
  const api = await backend(context, true, { roundReads: true, roundUndo: true, commitOnRetry: false })
  const peer = {}
  const shot = name => peer.page.screenshot({ path: info.outputPath(name + '-1180.png'), animations: 'disabled' })
  try {
    const round = await openPartialUndo(peer, page, api, browser)
    await expect(footer(peer.page)).toContainText('尚未確認')
    await expect(button(footer(peer.page), '復原這次點收')).toBeVisible()
    await shot('原輪結果')
    const confirm = await confirmDialog(peer.page)
    await expect(button(compact(peer.page), '取消')).toBeFocused()
    await expect(compact(peer.page)).toContainText('已成立的 1 筆各送一筆復原。')
    await expect(compact(peer.page)).not.toContainText('筆放棄')
    expect(api.reads.some(body => body.round_id === round.round_id && body.task_id === round.task_id)).toBe(true)
    await shot('復原確認')
    await confirm.click()
    await expect.poll(() => api.undos.size).toBe(1)
    await expect(footer(peer.page)).toContainText('已復原 1')
    await expect(footer(peer.page)).toContainText('扣分退回 20')
    await shot('部分復原結果')
    await work(peer.page, false, true)
    await taskBody(peer.page, '測試作業1').click()
    await expect(footer(peer.page)).toContainText('已復原 1')
    await expect.poll(async () => (await inspect(peer.page)).queue).toEqual([])
    await expect(button(footer(peer.page), '復原這次點收')).toHaveCount(0)
    await shot('沒有可復原原筆')
    expect(new Set(api.submitted.filter(op => op.type === 'op.undo').map(op => op.op_id)).size).toBe(1)
    expect([...api.undos.keys()]).toEqual([round.round_id])
    expect(api.cancelled).toEqual([])
    expect(await historySize(peer.page)).toBe(0)
  } finally {
    api.retryHeld.release()
    await peer.context?.close()
  }
})

for (const interruption of ['關窗', '換班', '登出', '甲機先復原']) {
  test(`乙機確認前${interruption}，固定原輪的預檢不得寫入`, async ({ page, context, browser }) => {
    const api = await backend(context, true, { roundReads: true, roundUndo: true })
    const peer = {}
    const held = deferred()
    try {
      const round = await openPartialUndo(peer, page, api, browser)
      const original = api.receipts.get(round.round_id)
      api.setReadOverride(async (route, body) => {
        if (body.round_id) await held.waiting
        const undo = api.undos.get(round.round_id)
        await route.fulfill({ json: {
          v: 1, server_time: round.registered_at, class_seq: undo ? 3 : 2, round,
          receipts: [{ op_id: round.round_id, receipt: original, undo_receipt: undo ?? null }],
          undo_eligibility: round.originals.map(({ op_id }) => ({ op_id,
            code: op_id !== round.round_id ? 'NOT_FOUND' : undo ? 'ALREADY_UNDONE' : 'OK',
          })),
        } }).catch(() => {})
      })
      const request = peer.page.waitForRequest(req => req.url().endsWith('/read/checkin-round') &&
        req.postDataJSON().round_id === round.round_id)
      await button(footer(peer.page), '復原這次點收').click()
      await request
      if (interruption === '關窗') await peer.page.keyboard.press('Escape')
      if (interruption === '換班') await peer.page.evaluate(() => window.__pptTest.shell.switchClass())
      if (interruption === '登出') await peer.page.evaluate(() => window.__pptTest.shell.signOut())
      if (interruption === '甲機先復原') {
        api.undos.set(round.round_id, { ...original, op_id: randomUUID(), class_seq: 3,
          result: { effects_added: [], effects_reversed: [], undo: { target_op_id: round.round_id } } })
      }
      held.release()
      await expect(compact(peer.page)).toHaveCount(0)
      if (interruption === '甲機先復原') await expect(footer(peer.page)).toContainText('已復原 1')
      expect(api.submitted.filter(op => op.type === 'op.undo')).toEqual([])
    } finally {
      held.release()
      api.retryHeld.release()
      await peer.context?.close()
    }
  })
}

test('甲機在放棄原筆時與乙機競送，原筆只退一次且自動復原由甲機送出', async ({ page, context, browser }) => {
  const api = await backend(context, true, { roundReads: true, roundUndo: true })
  const peer = {}
  const held = deferred()
  const arrived = deferred()
  try {
    const round = await openPartialUndo(peer, page, api, browser)
    await expect.poll(() => api.retryArrived).toBe(true)
    const [first, , late] = round.originals
    await taskBody(page, '測試作業1').click()
    const sourceConfirm = await confirmDialog(page)
    await expect(compact(page)).toContainText('還沒送出的 23 筆放棄。')
    const peerConfirm = await confirmDialog(peer.page)
    api.setBeforeUndo(async device => {
      if (device === peer.context) {
        arrived.release()
        await held.waiting
      }
    })
    await peerConfirm.click()
    await arrived.waiting
    await sourceConfirm.click()
    api.retryHeld.release()
    await expect.poll(() => api.undos.has(first.op_id) && api.undos.has(late.op_id)).toBe(true)
    held.release()
    await expect(footer(peer.page)).toContainText('已復原')
    await expect.poll(async () => (await inspect(peer.page)).queue).toEqual([])
    const competing = api.submitted.filter(op => op.type === 'op.undo' && op.payload.target_op_id === first.op_id)
    const codes = [...new Set(competing.map(op => api.receipts.get(op.op_id)?.code))].sort()
    expect(codes).toEqual(['ALREADY_UNDONE', 'OK'])
    expect(api.cancelled).not.toContain(first.op_id)
    expect(api.cancelled).toContain(late.op_id)
    expect(await historySize(peer.page)).toBe(0)
  } finally {
    held.release()
    api.retryHeld.release()
    await peer.context?.close()
  }
})

test('乙機部分復原遇到繳交衝突，逐筆明細沿用原輪受阻細節', async ({ page, context, browser }) => {
  const api = await backend(context, false, { commitAll: true, roundReads: true, roundUndo: true })
  const peer = {}
  try {
    const round = await openPartialUndo(peer, page, api, browser)
    const [first, conflict, ...others] = round.originals
    for (const row of others) api.ineligible.set(row.op_id, 'NOT_UNDOABLE')
    const confirm = await confirmDialog(peer.page)
    await expect(compact(peer.page)).toContainText('已成立的 2 筆各送一筆復原。')
    api.ineligible.set(conflict.op_id, 'UNDO_CONFLICT')
    await confirm.click()
    await expect(footer(peer.page)).toContainText('已復原 1')
    await button(footer(peer.page), '展開逐筆，1 筆需要處理').click()
    const rejected = detail(peer.page).locator(`[data-checkin-result-op="${conflict.op_id}"]`)
    await button(rejected, '怎麼處理').click()
    await expect(compact(peer.page, '這一筆撤不了').locator('dd').first()).toHaveText('補交')
    await work(peer.page, false, true)
    await taskBody(peer.page, '測試作業1').click()
    await button(footer(peer.page), '展開逐筆，1 筆需要處理').click()
    await expect(button(rejected, '怎麼處理')).toBeVisible()
    expect([...api.undos.keys()]).toEqual([first.op_id])
    expect(api.cancelled).toEqual([])
    expect(await historySize(peer.page)).toBe(0)
  } finally {
    await peer.context?.close()
  }
})

const deliveryTaskTitle = '測試作業1'

test('舊拒收與一般拒收在結果列與逐筆都顯示沒送成', async ({ page, context }) => {
  await backend(context, false, { commitAll: true })
  await context.route(`${origin}/api/v2/ops`, route => route.fulfill({
    json: {
      server_time: new Date().toISOString(), class_seq: 1,
      receipts: route.request().postDataJSON().ops.map((op, index) => ({
        op_id: op.op_id, status: 'rejected', code: 'STALE_STATE', class_seq: null, committed_at: null,
        changes: [], warnings: [], replayed: false,
        ...(index % 2 === 0 ? { current: { proposal: { confirmation_id: '舊筆' } } } : {}),
        result: { noop: true, transactions: [], effects_added: [], effects_reversed: [] },
      })),
    },
  }))
  await work(page, true, false, [deliveryTaskTitle])
  const handoff = await finish(page, deliveryTaskTitle)
  await expect.poll(async () => (await inspect(page)).queue).toEqual([])
  const count = `${handoff.operationIds.length} 筆沒送成`
  await expect(footer(page).getByRole('status')).toContainText(count)
  await expect(footer(page)).not.toContainText('需要處理')
  await button(footer(page), '展開逐筆').click()
  await expect(detail(page).getByRole('status')).toContainText(count)
  await expect(detail(page).getByRole('status')).not.toContainText('需要處理')
  const rows = detail(page).locator('tbody')
  await expect(rows.getByText('沒送成', { exact: true })).toHaveCount(handoff.operationIds.length)
  await expect(rows.getByRole('button')).toHaveCount(0)
})

test('斷線時頁首顯示離線、橫幅列待送筆數，重連後以原編號送出並顯示已同步', async ({ page, context }, info) => {
  const api = await backend(context, false, { commitAll: true })
  await work(page, true, false, [deliveryTaskTitle])
  const marker = page.locator('[data-sync-kind]')
  await expect(marker).toHaveAccessibleName('已同步')
  await page.screenshot({ path: info.outputPath('01-平常頁首.png') })

  const submit = `${origin}/api/v2/ops`
  await page.route(submit, route => route.abort('internetdisconnected'))
  await context.setOffline(true)
  const handoff = await finish(page, deliveryTaskTitle)
  await expect(marker).toHaveAccessibleName('離線')
  await expect(marker).toHaveRole('button')
  await marker.click()
  await expect(page.getByRole('dialog', { name: '連線與待送' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-banner]')).toHaveCount(1)
  await expect(page.locator('[data-banner=offline]')).toContainText(`待送 ${handoff.operationIds.length} 筆`)
  await page.screenshot({ path: info.outputPath('02-斷線等連線.png') })
  expect(api.submitted).toHaveLength(0)

  await page.unroute(submit)
  await context.setOffline(false)
  await expect.poll(() => api.submitted.map(op => op.op_id)).toEqual(handoff.operationIds)
  await expect(marker).toHaveAccessibleName('已同步')
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  await expect.poll(async () => (await inspect(page)).queue).toEqual([])
})

test('登入到期只出一行，重新登入沿用原入口', async ({ page, context }, info) => {
  await backend(context, false, { commitAll: true })
  const received = []
  const banner = page.locator('.ppt-banners')
  await context.route(`${origin}/api/v2/ops`, route => {
    received.push(...route.request().postDataJSON().ops.map(op => op.op_id))
    return route.fulfill({ status: 401, json: { error: { code: 'AUTH_EXPIRED' } } })
  })
  await work(page, true, false, [deliveryTaskTitle])
  const handoff = await finish(page, deliveryTaskTitle)
  await expect(banner).toHaveText(`!登入已到期待送 ${handoff.operationIds.length} 筆都還在這台裝置，重新登入後自動送出重新登入`)
  await expect(banner.getByRole('button', { name: '重新登入' })).toBeEnabled()
  expect(received).toEqual(handoff.operationIds)
  await page.screenshot({ path: info.outputPath('03-登入已到期.png') })
  expect((await inspect(page)).queue.map(op => op.op_id)).toEqual(handoff.operationIds)
})

test('來源拒絕留本機證據，異常一行可開啟詳情', async ({ page, context }, info) => {
  await backend(context, false, { commitAll: true })
  await context.route(`${origin}/api/v2/ops`, route => route.fulfill({
    status: 403, json: { error: { code: 'ORIGIN_FORBIDDEN' } },
  }))
  await work(page, true, false, [deliveryTaskTitle])
  const handoff = await finish(page, deliveryTaskTitle)
  const banner = page.locator('.ppt-banners')
  const details = banner.getByRole('button', { name: '查看', exact: true })
  await expect(banner).toHaveText(`!有 ${handoff.operationIds.length} 則需要處理查看`)
  await expect.poll(async () => (await inspect(page)).queue).toEqual([])
  expect((await inspect(page)).attention.map(record => record.op_id).sort()).toEqual([...handoff.operationIds].sort())
  await expect(footer(page)).toContainText(`${handoff.operationIds.length} 筆尚未確認`)
  await expect(footer(page)).not.toContainText('需要處理')
  await button(footer(page), '展開逐筆').click()
  const resultRows = detail(page).locator('tbody')
  await expect(resultRows.getByText('尚未確認', { exact: true })).toHaveCount(handoff.operationIds.length)
  await expect(resultRows.getByRole('button')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.screenshot({ path: info.outputPath('04-送出有異常.png') })

  await details.click()
  const dialog = page.getByRole('dialog', { name: '連線與待送' })
  await expect(dialog).toContainText('測試01')
  await expect(dialog).toContainText('作業點收')
  await expect(dialog).toContainText('網站設定不允許送出')
  await expect(dialog).not.toContainText('ORIGIN_FORBIDDEN')
  await expect(dialog.locator('.ppt-delivery-details').first()).toHaveCSS('overflow-wrap', 'anywhere')
  await page.screenshot({ path: info.outputPath('05-查看詳情.png') })
  await dialog.locator('.ppt-delivery-details').filter({ hasText: '測試01' }).getByRole('button', { name: '知道了', exact: true }).click()
  await expect(dialog).toBeVisible()
  await expect.poll(async () => (await inspect(page)).attention.map(record => record.op_id).sort()).toEqual(handoff.operationIds.slice(1).sort())
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  if (handoff.operationIds.length > 1) await expect(details).toBeFocused()
  else await expect(page.locator('[data-page]')).toBeFocused()

})

test('班級存取遭拒留住原件，工作畫面和地圖都不要求重新登入', async ({ page, context }) => {
  await backend(context, false, { commitAll: true })
  await context.route(`${origin}/api/v2/ops`, route => route.fulfill({
    status: 403, json: { error: { code: 'CLASS_FORBIDDEN' } },
  }))
  await work(page, true)
  const handoff = await finish(page)
  const banner = page.locator('.ppt-banners')
  for (const view of ['work', 'map']) {
    await page.evaluate(view => window.__pptTest.shell.navigate(view), view)
    await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('卡住 1')
    await expect(page.locator('[data-banner]')).toHaveCount(0)
    await expect(banner.getByRole('button', { name: '重新登入' })).toHaveCount(0)
    const queued = (await inspect(page)).queue
    expect(queued.map(op => op.op_id)).toEqual(handoff.operationIds)
  }
  await page.locator('[data-sync-kind]').click()
  const dialog = page.getByRole('dialog', { name: '連線與待送' })
  await expect(dialog).toContainText('目前無法存取這個班級')
  await expect(dialog.getByRole('row').filter({ hasText: '目前無法存取這個班級' }).filter({ hasText: '卡在這裡' })
    .getByRole('button', { name: '放棄', exact: true })).toBeVisible()
})


test('正式登出保留尚未補建的點收復原，同帳重新登入後接續建立', async ({ page, context }) => {
  await backend(context, false)
  const submitted = deferred()
  const releaseSubmit = deferred()
  const date = new Date().toISOString()
  let originalId
  await page.route(`${origin}/api/v2/**`, async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    if (path.endsWith('/ops') && body.ops[0].type === 'submission.set_status') {
      originalId = body.ops[0].op_id
      submitted.release()
      await releaseSubmit.waiting
      return route.abort('connectionreset')
    }
    if (path.endsWith('/ops/cancel') && body.op_id === originalId) {
      return route.fulfill({ json: { server_time: date, receipt: {
        op_id: originalId, status: 'committed', code: 'OK', class_seq: 2, committed_at: date,
        result: { noop: true, transactions: [], effects_added: [], effects_reversed: [] },
        changes: [], warnings: [], replayed: false,
      } } })
    }
    if (path.endsWith('/ops')) return route.abort('connectionreset')
    if (path.endsWith('/logout')) return route.fulfill({ json: { ok: true } })
    if (path.endsWith('/login')) {
      return route.fulfill({ json: { ...response({ ...teacher, id: DEMO_SCOPE.accountId }, renewedToken),
        server_time: date, expires_at: new Date(Date.parse(date) + 86_400_000).toISOString(),
      } })
    }
    return route.fallback()
  })

  const history = () => storage(page, 'checkInHistory', 'get', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId])
  try {
    await work(page, true)
    await finish(page)
    await submitted.waiting
    await expect.poll(async () => (await inspect(page)).queue[0]?.status).toBe('sending')
    await (await confirmDialog(page)).click()
    await expect.poll(async () => (await history())?.rows[0]?.abandonRequested).toBe(true)
    // 攔下一次自動建單交易的寫入，讓原收據可提交，且保留尚未建單的時間窗。
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add
      window.restoreCheckinUndoAdd = () => { IDBObjectStore.prototype.add = add }
      IDBObjectStore.prototype.add = function (value) {
        if (this.name === 'queuedOps' && value.type === 'op.undo') {
          throw new DOMException('測試中斷自動補建', 'InvalidStateError')
        }
        return add.call(this, value)
      }
    })
    releaseSubmit.release()
    await expect.poll(async () => (await history())?.rows[0]?.original?.phase).toBe('committed')
    await expect.poll(() => storage(page, 'queuedOps', 'getAll')).toEqual([])
    // 先確認取消競態的提示已落地，再移去它，單獨驗證歷史中的復原意圖。
    expect(await storage(page, 'needsAttention', 'getAll')).toMatchObject([
      { op_id: originalId, reason: 'CANCEL_ALREADY_SETTLED' },
    ])
    await storage(page, 'needsAttention', 'delete', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId, originalId])
    expect(await storage(page, 'needsAttention', 'getAll')).toEqual([])
    expect(await storage(page, 'checkInDrafts', 'getAll')).toEqual([])
    const preserved = await history()
    expect(preserved.rows[0]).toMatchObject({ opId: originalId, abandonRequested: true })
    expect(preserved.rows[0].undo).toBeUndefined()

    await revealWorkFunctions(page)
    await button(page.locator('.ppt-work-topbar'), '村莊設定').click()
    const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
    await settings.getByRole('tab', { name: '雲端同步', exact: true }).click()
    await button(settings, '登出').click()
    await expect(loginButton(page)).toBeVisible()
    expect(await readLogin(page)).toBeUndefined()
    expect(await history()).toEqual(preserved)

    await page.evaluate(() => window.restoreCheckinUndoAdd())
    await signIn(page)
    await expect.poll(history).toMatchObject({ rows: [
      { opId: originalId, undo: { automatic: true, phase: 'queued' } }, ...preserved.rows.slice(1),
    ] })
    expect(await storage(page, 'queuedOps', 'getAll')).toMatchObject([
      { type: 'op.undo', payload: { target_op_id: originalId } },
    ])
  } finally {
    releaseSubmit.release()
  }
})

for (const [stateName, state, reason] of [
  ['未建成', { notCreated: true }, '這個班還沒建成，復原只會放棄還沒送出的'],
  ['已封存', { classSummary: { status: 'archived' }, classSummaryRev: 8 }, '這個班已封存，只能放棄還沒送出的'],
]) {
  test(`${stateName} 點收混合結果只放棄，取消競態保留成立收據`, async ({ page, context }) => {
    const api = await backend(context, true)
    try {
      await work(page, true)
      const handoff = await finish(page)
      const [first, second, raced, ...remaining] = handoff.operationIds
      await expect(footer(page)).toContainText('1 筆已成立')
      await expect(footer(page)).toContainText('23 筆待送')
      await expect.poll(() => api.retryArrived).toBe(true)
      await page.evaluate(state => window.__pptTest.studentMode.setClassState(state), state)
      await expect(footer(page)).toContainText(reason)
      const action = await confirmDialog(page)
      await expect(compact(page)).toContainText(reason)
      await expect(compact(page)).toContainText('已成立的 0 筆各送一筆復原。')
      await expect(compact(page)).toContainText('還沒送出的 23 筆放棄。')
      await action.click()
      await expect.poll(async () => (await inspect(page)).queue.map(op => op.status)).toEqual(Array(23).fill('cancelling'))
      api.retryHeld.release()
      await expect.poll(async () => (await inspect(page)).queue.length, { timeout: 25000 }).toBe(0)
      expect(api.cancelled.slice().sort()).toEqual([raced, ...remaining].sort())
      expect(api.receipts.get(first).status).toBe('committed')
      expect(api.receipts.get(second).status).toBe('rejected')
      expect(api.receipts.get(raced).status).toBe('committed')
      expect(api.submitted.filter(op => op.type === 'op.undo')).toEqual([])
      const history = await storage(page, 'checkInHistory', 'get', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId])
      const row = history.rows.find(row => row.opId === raced)
      expect(row).toMatchObject({ abandonRequested: true, abandonOnly: true, original: { phase: 'committed' } })
      expect(row.undo).toBeUndefined()
    } finally {
      api.retryHeld.release()
    }
  })
}
