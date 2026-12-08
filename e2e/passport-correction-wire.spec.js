import process from 'node:process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { button, compact, DEMO_ROWS, DEMO_SCOPE, enter, FIRST, NOW, openCard, passport, queue, row,
  SECOND, submission, tab, task } from './passport-fixture.js'
import { pinButton, pinHeader, saveTestPin } from './pin-fixture.js'

const origin = process.env.PPT_BACKEND_ORIGIN
const result = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
const round = (id, status, number = 1, student = FIRST, taskId = 'task-1') => ({
  entity: 'correction', key: { correction_id: id }, rev: status === 'confirmed' ? 3 : 2,
  value: { student_id: student, task_id: taskId, status, round: number, due_on: null, note: null },
})
const section = (page, id = 'round-1') => passport(page).locator('[data-correction-id="' + id + '"]')
const ledgerRow = (page, id) => passport(page).locator('[data-transaction-id="' + id + '"]')

test.use({ viewport: { width: 1180, height: 820 }, timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })
test.beforeEach(() => {
  test.skip(!origin, '需指定本機受控收據入口')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
})

async function shot(page, name) {
  if (!process.env.PPT_PASSPORT_CORRECTION_SHOTS) return
  await page.screenshot({ path: join(process.env.PPT_PASSPORT_CORRECTION_SHOTS, name + '.png'), animations: 'disabled' })
}

async function setup(page, context, { status = 'confirmed', before = 'required', conflict, withReceipt = true,
  extra = [], withSubmission = true, effect, seat = 1, title = '測試作業1', open = true, displayBalance,
  comparison = false } = {}) {
  const studentId = seat === 1 ? FIRST : SECOND
  const own = round('round-1', status, 1, studentId)
  const operations = status === 'confirmed' ? [{
    op_id: 'confirm-round-1', type: 'correction.confirm', payload: { correction_id: 'round-1' },
    class_seq: 3, actor_kind: 'teacher', committed_at: NOW, client_time: NOW,
  }] : []
  const rows = [...DEMO_ROWS, task('task-1', title, '2026-11-15'),
    ...(withSubmission ? [submission('task-1', 'on_time', studentId)] : []), own, ...extra]
  if (!comparison) rows.push(task('task-2', '測試作業2', '2026-11-15'),
    round('other-student', 'required', 1, studentId === FIRST ? SECOND : FIRST),
    round('other-task', 'required', 1, studentId, 'task-2'))
  for (const entry of extra.filter(entry => entry.value.status === 'confirmed')) {
    const id = entry.key.correction_id
    operations.push({ op_id: 'confirm-' + id, type: 'correction.confirm', payload: { correction_id: id },
      class_seq: 4, actor_kind: 'teacher', committed_at: NOW, client_time: NOW })
  }
  if (displayBalance !== undefined) {
    rows.push(row('account', { student_id: studentId }, { balance: displayBalance, total_earned: displayBalance }, 2))
  }
  const transactions = []
  const root = effect && { transaction_id: 'effect-root', student_id: studentId, kind: 'rule_auto',
    amount: effect.amount, earned_delta: effect.amount, reason: '測試點數', class_seq: 3,
    op_id: status === 'confirmed' ? 'confirm-round-1' : 'overdue-round-1',
    occurred_at: '2026-11-13T16:00:00.000Z', effective_at: '2026-11-13T16:00:00.000Z' }
  let balance = effect?.active ?? effect?.amount
  let account
  if (root) {
    transactions.push(root)
    if (effect.active !== undefined) transactions.push({ ...root, kind: effect.reversed ? 'reversal' : 'correction',
      amount: effect.active - root.amount, earned_delta: effect.active - root.amount,
      transaction_id: 'effect-adjustment', op_id: 'adjust-root', root_transaction_id: root.transaction_id,
      class_seq: 4, occurred_at: '2026-11-14T16:00:00.000Z' })
    account = row('account', { student_id: studentId }, { balance, total_earned: balance }, 2)
    rows.push(account)
  }
  const sent = []
  let rejection = conflict
  let available = true
  let hold = false
  let reads = 0
  let seq = 5
  let lastChanges = []
  const original = {
    status: 'committed', code: 'OK', op_id: 'confirm-round-1', op_type: 'correction.confirm',
    class_seq: 3, committed_at: NOW, changes: [{ entity: own.entity, key: own.key, rev: 3, prev_rev: 2,
      value: { status: 'confirmed' }, prev_value: { status: before } }],
    warnings: [], result,
  }
  await context.route('**/api/v2/**', async route => {
    const path = new URL(route.request().url())
    if (path.origin !== origin || !available) return route.abort()
    const reply = body => route.fulfill({ json: { server_time: NOW, ...body } })
    const body = route.request().postDataJSON()
    if (path.pathname.endsWith('/auth/pin')) {
      return reply({ pin: { status: 'set', salt: body.salt, hash: body.hash, iterations: body.iterations } })
    }
    if (path.pathname.endsWith('/read/classes')) return reply({ classes: [] })
    if (path.pathname.endsWith('/read/state') || path.pathname.endsWith('/read/changes')) {
      reads++
      const full = path.pathname.endsWith('/state')
      return reply({ class_id: DEMO_SCOPE.classId, class_seq: seq, legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { rows, transactions: { items: transactions, next: null }, operations: { items: operations, next: null } } :
          { full: false, since_seq: body.since_seq, rows: seq > body.since_seq ? lastChanges : [],
            transactions: transactions.filter(entry => entry.class_seq > body.since_seq),
            operations: operations.filter(op => op.class_seq > body.since_seq) }),
      })
    }
    if (path.pathname.endsWith('/ops/lookup')) return reply({ results: body.op_ids.map(id =>
      withReceipt && id === original.op_id ? original : { op_id: id, status: 'unknown' }) })
    if (!path.pathname.endsWith('/ops')) return route.abort()
    if (hold) return route.abort()
    const receipts = body.ops.map(op => {
      sent.push(op)
      const current = rejection === 'open_round_exists' ? {
        reason: rejection, correction_id: 'round-2', value: { status: 'required' },
      } : { reason: rejection, correction_id: 'round-1', value: own.value }
      if (rejection) return { op_id: op.op_id, status: 'rejected', replayed: false,
        code: rejection === 'already_undone' ? 'ALREADY_UNDONE' : op.type === 'op.undo' ? 'UNDO_CONFLICT' : 'STALE_STATE', current,
        committed_at: null, class_seq: null, changes: [], warnings: [], result,
      }
      const nextStatus = { 'op.undo': before, 'correction.cancel': 'cancelled', 'correction.confirm': 'confirmed',
        'submission.set_status': op.payload.status }[op.type]
      const target = op.type === 'submission.set_status' ? rows.find(item => item.entity === 'submission' &&
        item.key.task_id === op.payload.task_id && item.key.student_id === op.payload.student_id) : own
      const prev_value = target.value
      const prev_rev = target.rev
      target.value = { ...target.value, status: nextStatus }
      target.rev++
      target.last_op_id = op.op_id
      lastChanges = [{ ...target }]
      operations.push({ ...op, class_seq: ++seq, actor_kind: 'teacher', committed_at: NOW })
      const changes = [{ ...target, prev_value, prev_rev }]
      const reversed = root && !effect.reversed && (op.type === 'op.undo' || op.payload.reverse_effects === true)
      let outcome = result
      if (reversed) {
        const reversal = { ...root, transaction_id: 'effect-reversal', root_transaction_id: root.transaction_id,
          kind: 'reversal', op_id: op.op_id, amount: -balance, earned_delta: -balance, class_seq: seq, occurred_at: NOW }
        transactions.push(reversal)
        outcome = { ...result, transactions: [reversal.transaction_id], effects_reversed: [{
          event: root.amount > 0 ? 'correction.confirmed' : 'correction.overdue',
          subject_kind: 'correction', subject_key: own.key.correction_id, effective_amount: balance,
        }] }
        const prior = account.value
        balance = 0
        account.value = { balance, total_earned: balance }
        account.rev++
        lastChanges.push({ ...account })
        changes.push({ ...account, prev_rev: account.rev - 1, prev_value: prior, last_op_id: op.op_id })
      }
      return { op_id: op.op_id, status: 'committed', code: 'OK', replayed: false, committed_at: NOW,
        class_seq: seq, changes, warnings: [], result: outcome,
      }
    })
    return reply({ receipts, class_seq: seq })
  })
  await enter(page, { rows, operations, token: 'a'.repeat(64) })
  await page.evaluate(data => window.__pptTest.passport.load(data), { rows, operations, transactions, seq })
  if (open) await openCard(page, seat)
  return { sent, get reads() { return reads }, reject(reason) { rejection = reason }, offline(value) { available = !value },
    hold(value) { hold = value } }
}

async function choose(page, status = 'required') {
  const current = section(page)
  await current.getByLabel('改狀態').selectOption(status, { timeout: 4000 })
  return current
}

for (const before of ['required', 'returned']) {
  test(`改回要訂正只撤同輪原操作並還原 ${before}`, async ({ page, context }) => {
    const server = await setup(page, context, { before, withSubmission: before === 'required' })
    const current = await choose(page)
    expect(server.sent).toEqual([])
    await button(current, '儲存狀態').click()
    await expect(current.getByRole('status')).toContainText('已改為要訂正。')
    await expect(current).toHaveAttribute('data-correction-status', before)
    expect(server.sent.map(({ type, payload }) => ({ type, payload }))).toEqual([
      { type: 'op.undo', payload: { target_op_id: 'confirm-round-1' } },
    ])
    if (before === 'required') await expect(passport(page).locator('[data-task-id="task-1"]')).toContainText('準時')
    await expect(section(page, 'other-student')).toHaveCount(0)
    await expect(section(page, 'other-task')).toHaveAttribute('data-correction-status', 'required')
  })
}

for (const status of ['required', 'returned']) {
  for (const refund of [true, false]) {
    test(`取消 ${status} 並${refund ? '退分' : '保留分數'}`, async ({ page, context }) => {
      const server = await setup(page, context, { status })
      const current = section(page)
      const more = button(current, '更多')
      await more.focus({ timeout: 4000 })
      await page.keyboard.press('ArrowDown')
      const menu = current.getByRole('menuitem', { name: '取消這一輪' })
      await expect(menu).toBeFocused()
      await page.keyboard.press('Enter')
      const dialog = compact(page).filter({ hasText: '退回這一輪已扣的分？' })
      await expect(button(dialog, '取消')).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(button(dialog, '不退分')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(button(dialog, '取消')).toBeFocused()
      if (status === 'required' && refund) await shot(page, '02-取消這一輪')
      await page.keyboard.press('Space')
      await expect(dialog).toHaveCount(0)
      await expect(more).toBeFocused()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Space')
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(more).toBeFocused()
      expect(server.sent).toEqual([])
      await more.click()
      await menu.click()
      await button(dialog, refund ? '退分' : '不退分').click()
      await expect(current.getByRole('status')).toContainText('已取消這一輪。')
      await expect(current).toHaveAttribute('data-correction-status', 'cancelled')
      expect(server.sent.map(({ type, payload, expect: basis }) => ({ type, payload, basis }))).toEqual([{
        type: 'correction.cancel', payload: { correction_id: 'round-1', reverse_effects: refund }, basis: { rev: 2 },
      }])
      await tab(page, '存摺與操作').click()
      await expect(passport(page).locator('[data-transaction-id]')).toHaveCount(0)
    })
  }
}

test('另有未結束的輪次時只帶路到現有輪', async ({ page, context }) => {
  const server = await setup(page, context, { conflict: 'open_round_exists', extra: [round('round-2', 'required', 2)] })
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  const dialog = compact(page).filter({ hasText: '另有一輪訂正還沒結束' })
  await expect(dialog).toBeVisible()
  await shot(page, '03-撤不了-另有輪次')
  const changed = { ...round('round-2', 'returned', 2), rev: 3 }
  await page.evaluate(row => window.__pptTest.passport.load({ rows: [row], seq: 6 }), changed)
  await button(dialog, '看輪次').click()
  await expect(section(page, 'round-2').getByRole('heading')).toBeFocused()
  await expect(section(page, 'round-2')).toHaveAttribute('data-correction-status', 'returned')
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  expect(server.sent.map(op => op.type)).toEqual(['op.undo'])
  expect((await queue(page)).pending).toEqual([])
})

test('基準已改時保留現值與定案拒絕', async ({ page, context }) => {
  const server = await setup(page, context, { conflict: 'basis_changed' })
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  const dialog = compact(page).filter({ hasText: '後來被改過，原本的動作是訂正' })
  await expect(dialog.getByText('目前不能回復')).toBeVisible()
  await shot(page, '04-撤不了-後來被改過')
  await button(dialog, '關掉').click()
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  await expect(current.getByRole('status')).toContainText('沒存成')
  expect(server.sent.map(op => op.type)).toEqual(['op.undo'])
})

test('離線只知原動作也可排隊，拒絕後解除待送並保留現值', async ({ page, context }) => {
  const server = await setup(page, context, { withReceipt: false, before: 'returned' })
  server.offline(true)
  await context.setOffline(true)
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  await expect(current.getByRole('status')).toContainText('待送')
  await expect(current.getByLabel('改狀態')).toBeDisabled()
  expect((await queue(page)).pending.map(op => op.type)).toEqual(['op.undo'])
  await shot(page, '06-待送')
  await button(passport(page), '關閉').click()
  await openCard(page)
  await expect(current.getByRole('status')).toContainText('待送')
  server.reject('basis_changed')
  server.offline(false)
  await context.setOffline(false)
  const dialog = compact(page).filter({ hasText: '後來被改過，原本的動作是訂正' })
  await expect(dialog).toBeVisible()
  await button(dialog, '關掉').click()
  await expect(current.getByRole('status')).not.toContainText('待送')
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  expect((await queue(page)).attention).toMatchObject([{ code: 'UNDO_CONFLICT' }])
  await shot(page, '07-被拒絕')
})

test('有原收據的待送撤銷預估舊交回，拒絕後退回已訂正', async ({ page, context }) => {
  const server = await setup(page, context, { before: 'returned' })
  server.hold(true)
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  await expect(current.getByRole('status')).toContainText('待送')
  await expect(current).toHaveAttribute('data-correction-status', 'returned')
  await context.setOffline(true)
  server.reject('basis_changed')
  server.hold(false)
  await context.setOffline(false)
  await expect(compact(page)).toBeVisible()
  await button(compact(page), '關掉').click()
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  await expect(current.getByRole('status')).toContainText('沒存成')
})

test('離線撤銷恢復連線後只送一次並依原收據定案', async ({ page, context }) => {
  const server = await setup(page, context, { before: 'returned', withReceipt: false })
  server.offline(true)
  await context.setOffline(true)
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  await expect(current.getByRole('status')).toHaveText('待送')
  await button(passport(page), '關閉').click()
  await openCard(page)
  await expect(current.getByRole('status')).toHaveText('待送')
  server.offline(false)
  await context.setOffline(false)
  await expect(current.getByRole('status')).toHaveText('已改為要訂正。')
  await expect(current).toHaveAttribute('data-correction-status', 'returned')
  expect(server.sent.map(({ type, payload }) => ({ type, payload }))).toEqual([
    { type: 'op.undo', payload: { target_op_id: 'confirm-round-1' } },
  ])
})

test('離線取消重開仍待送，恢復連線後取消成立', async ({ page, context }) => {
  const server = await setup(page, context, { status: 'returned' })
  server.offline(true)
  await context.setOffline(true)
  const current = section(page)
  await button(current, '更多').click()
  await current.getByRole('menuitem', { name: '取消這一輪' }).click()
  await button(compact(page), '不退分').click()
  await expect(current.getByRole('status')).toHaveText('待送')
  await expect(current).toHaveAttribute('data-correction-status', 'cancelled')
  await button(passport(page), '關閉').click()
  await openCard(page)
  await expect(current.getByRole('status')).toHaveText('待送')
  server.offline(false)
  await context.setOffline(false)
  await expect(current.getByRole('status')).toHaveText('已取消這一輪。')
  expect(server.sent.map(op => op.type)).toEqual(['correction.cancel'])
})

test('拒絕取消時移除待送投影並保留待處理紀錄', async ({ page, context }) => {
  const server = await setup(page, context, { status: 'returned' })
  server.offline(true)
  await context.setOffline(true)
  const current = section(page)
  await button(current, '更多').click()
  await current.getByRole('menuitem', { name: '取消這一輪' }).click()
  await button(compact(page), '退分').click()
  await expect(current.getByRole('status')).toHaveText('待送')
  server.reject('basis_changed')
  server.offline(false)
  await context.setOffline(false)
  await expect(current.getByRole('status')).toContainText('沒存成')
  await expect(current).toHaveAttribute('data-correction-status', 'returned')
  expect((await queue(page)).attention).toMatchObject([{ code: 'STALE_STATE' }])
})

test('已被撤銷會重讀且不顯示成功', async ({ page, context }) => {
  const server = await setup(page, context, { conflict: 'already_undone' })
  const current = await choose(page)
  const reads = server.reads
  await button(current, '儲存狀態').click()
  await expect(current.getByRole('status')).toContainText('沒存成')
  await expect.poll(() => server.reads).toBeGreaterThan(reads)
  await expect(compact(page)).toHaveCount(0)
  expect(server.sent.map(op => op.type)).toEqual(['op.undo'])
})

test('鎖上可更正訂正與繳交，兩個操作各自保留另一筆狀態', async ({ page, context }) => {
  const server = await setup(page, context, { status: 'returned', open: false })
  await saveTestPin(page)
  await pinButton(pinHeader(page), '已解鎖').click()
  await openCard(page)
  const current = await choose(page, 'confirmed')
  const checkin = passport(page).locator('[data-task-id="task-1"]')
  await button(current, '儲存狀態').click()
  await expect(current.getByRole('status')).toContainText('已標記訂正完成。')
  await expect(checkin).toContainText('準時')
  await button(checkin, '補交').click()
  await expect(checkin.locator('[aria-pressed="true"]')).toHaveText('補交')
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  await expect.poll(() => server.sent.map(op => op.type)).toEqual(['correction.confirm', 'submission.set_status'])
})

test('基準改過可帶到原獎勵根交易，點擊只定位', async ({ page, context }) => {
  const server = await setup(page, context, { conflict: 'basis_changed', effect: { amount: 5 } })
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  const dialog = compact(page).filter({ hasText: '只退回那筆獎勵' })
  await button(dialog, '退回這筆').click()
  const root = ledgerRow(page, 'effect-root')
  await expect(root).toBeFocused()
  await expect(button(root, '退回這筆')).toBeEnabled()
  expect(server.sent.map(op => op.type)).toEqual(['op.undo'])
})

for (const { effect, refund, amount, remains } of [
  { effect: { amount: 5 }, refund: '存摺沖回原加的 5 分。', amount: '-5', remains: false },
  { effect: { amount: 5, active: 3 }, refund: '存摺沖回原加的 3 分。', amount: '-3', remains: false },
  { effect: { amount: 5, active: 0, reversed: true }, remains: true },
]) {
  test(`存摺依成立流水呈現訂正獎勵${refund ? '沖回 ' + amount : '已沖回'}`, async ({ page, context }) => {
    await setup(page, context, { effect })
    const current = await choose(page)
    await button(current, '儲存狀態').click()
    await expect(current.getByRole('status')).toContainText('已改為要訂正。')
    if (refund) await expect(current.getByRole('status')).toContainText(refund)
    else await expect(current.getByRole('status')).not.toContainText('存摺沖回')
    await tab(page, '存摺與操作').click()
    const root = ledgerRow(page, 'effect-root')
    const entry = ledgerRow(page, remains ? 'effect-adjustment' : 'effect-reversal')
    await expect(root).toContainText('11/14')
    await expect(root).toContainText('+5')
    await expect(entry).toContainText(remains ? '-5' : amount)
    await expect(entry.getByRole('cell').last()).toHaveText('0')
    await expect(ledgerRow(page, 'effect-reversal')).toHaveCount(remains ? 0 : 1)
    if (effect.active === 3) await shot(page, '05-存摺沖回')
  })
}

for (const { name, active, choice, refund } of [
  { name: '扣分部分調整後依有效金額退分', active: -3, choice: '退分', refund: '存摺沖回原扣的 3 分。' },
  { name: '扣分有效金額歸零仍有沖回流水', active: 0, choice: '退分' },
  { name: '不退分保留扣分流水與餘額', active: -3, choice: '不退分' },
]) {
  test(name, async ({ page, context }) => {
    const server = await setup(page, context, { status: 'required', effect: { amount: -5, active } })
    const current = section(page)
    await button(current, '更多').click()
    await current.getByRole('menuitem', { name: '取消這一輪' }).click()
    await button(compact(page), choice).click()
    await expect(current.getByRole('status')).toContainText('已取消這一輪。')
    if (refund) await expect(current.getByRole('status')).toContainText(refund)
    else await expect(current.getByRole('status')).toHaveText('已取消這一輪。')
    await tab(page, '存摺與操作').click()
    await expect(ledgerRow(page, 'effect-root')).toContainText('-5')
    const reversed = choice === '退分'
    const reversal = ledgerRow(page, 'effect-reversal')
    await expect(reversal).toHaveCount(reversed ? 1 : 0)
    if (reversed) {
      await expect(reversal.getByRole('cell').nth(2)).toHaveText(active ? '+3' : '0')
      await expect(reversal.getByRole('cell').last()).toHaveText('0')
    } else {
      await expect(ledgerRow(page, 'effect-adjustment').getByRole('cell').last()).toHaveText('-3')
    }
    expect(server.sent[0].payload.reverse_effects).toBe(reversed)
  })
}

test('快照中的完成輪表單與窄版尺寸', async ({ page, context }) => {
  await setup(page, context, { seat: 2, title: '國語習作 第 3 課', withSubmission: false, displayBalance: 1280,
    comparison: true })
  const current = section(page)
  await expect(current).toContainText('訂正完成')
  await expect(button(current, '儲存狀態')).toBeDisabled()
  await shot(page, '01-B4-1180-產品')
  await page.setViewportSize({ width: 390, height: 844 })
  await current.scrollIntoViewIfNeeded()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  for (const control of await current.locator('select, button').all()) {
    const { height, width, font } = await control.evaluate(element => ({
      height: element.getBoundingClientRect().height,
      width: element.getBoundingClientRect().width,
      font: Number.parseFloat(getComputedStyle(element).fontSize),
    }))
    expect(height).toBeGreaterThanOrEqual(44)
    expect(width).toBeGreaterThanOrEqual(44)
    expect(font).toBeGreaterThanOrEqual(12)
  }
  await shot(page, '08-390-護照訂正列')
})

test('訂正版本更新後重設草稿，沒有送出操作', async ({ page, context }) => {
  const server = await setup(page, context)
  const current = await choose(page)
  await expect(button(current, '儲存狀態')).toBeEnabled()
  const revised = { ...round('round-1', 'confirmed'), rev: 4, basis_rev: 4 }
  await page.evaluate(row => window.__pptTest.passport.load({ rows: [row], seq: 6 }), revised)
  await expect(current.getByLabel('改狀態')).toHaveValue('confirmed')
  await expect(button(current, '儲存狀態')).toBeDisabled()
  expect(server.sent).toEqual([])
})

test('從成果直達較早的一輪，普通入口仍只列最近完成輪', async ({ page, context }) => {
  const server = await setup(page, context, { status: 'required', open: false, withSubmission: false,
    extra: [round('round-2', 'confirmed', 2)] })
  await button(page.locator('.ppt-today-card').filter({ hasText: '測試作業1' }), '更多').click()
  await page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true }).click()
  const group = page.locator('.ppt-correction-group').filter({ hasText: '測試作業1' })
  await button(group, '01 測試01 要訂正').click()
  await button(group, '送出 1 人').click()
  const entry = button(page.getByRole('navigation', { name: '訂正完成' }), '01 測試01｜訂正完成')
  await expect(entry).toBeVisible()
  await openCard(page)
  await expect(section(page, 'round-2')).toBeVisible()
  await expect(section(page)).toHaveCount(0)
  await button(passport(page), '關閉').click()
  await entry.click()
  await expect(section(page).getByRole('heading')).toBeFocused()
  await expect(section(page, 'round-2')).toBeVisible()
  expect(server.sent.map(op => op.type)).toEqual(['correction.confirm'])
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
})
