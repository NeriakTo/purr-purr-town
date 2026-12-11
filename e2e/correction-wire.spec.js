import { expect, test } from '@playwright/test'
import { shownDate } from './date-field-fixture.js'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { pinButton, pinHeader, pinPrompt, saveTestPin } from './pin-fixture.js'
import { DEMO_REVIEW_SCOPE, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const origin = process.env.PPT_BACKEND_ORIGIN
const title = '測試作業1'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const task = page => page.locator('.ppt-today-card').filter({ hasText: title })
const tracking = page => page.locator('.ppt-correction-tracking')
const result = page => tracking(page).locator('.ppt-correction-result')
const toggle = (page, seat) => tracking(page).getByRole('button', {
  name: new RegExp('^' + String(seat).padStart(2, '0') + ' .*(要訂正|待看|已訂正)$'),
})
const inspect = (page, scope) => page.evaluate(scope => window.__pptTest.studentMode.inspect(scope), scope)
test.use({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })

function sampleRound(taskId, seat, status = 'required') {
  return { entity: 'correction', key: { correction_id: randomUUID() }, rev: 1, value: {
    round: 1, task_id: taskId, student_id: studentIdOf(seat), status, due_on: null, note: null,
  } }
}

async function wire(context) {
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const time = new Date().toISOString()
  let seq = 1
  let unavailable = false
  let blockedOnUndo = null
  let undoCurrent = null
  let rejectOnConfirm = null
  let dropSubmit = false
  let dropCancel = false
  const operations = []
  const cancellations = []
  const rounds = new Map()
  const previous = new Map()
  const saved = new Map()
  const redos = new Map()
  const rejections = new Map()
  const outcome = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
  const makeReceipt = (op, status, code, fields) => ({
    op_id: op.op_id, replayed: false, status, code, changes: [], result: outcome, warnings: [],
    class_seq: status === 'committed' ? ++seq : null, committed_at: status === 'committed' ? time : null, ...fields,
  })
  function apply(op) {
    if (saved.has(op.op_id)) return { ...saved.get(op.op_id), replayed: true }
    const reference = previous.get(op.payload.target_op_id)
    const id = op.payload.correction_id ?? reference?.id
    const prior = rounds.get(id)
    if (rejections.get(op.type)) {
      const code = rejections.get(op.type)
      const current = code === 'STALE_STATE' ? { rev: prior.rev + 1, value: prior.value } : undefined
      return makeReceipt(op, 'rejected', code, { current })
    }
    if (['correction.redo', 'correction.set_due', 'correction.cancel'].includes(op.type) ||
        (op.type === 'op.undo' && redos.has(op.payload.target_op_id))) {
      function update(key, value) {
        const old = rounds.get(key)
        const row = { entity: 'correction', key: { correction_id: key },
          rev: (old?.rev ?? 0) + 1, last_op_id: op.op_id, value: { ...old?.value, ...value } }
        rounds.set(key, row)
        return { ...row, prev_rev: old?.rev ?? 0, prev_value: old?.value ?? null }
      }
      let changes
      if (op.type === 'correction.redo') {
        const related = [...rounds.values()].filter(row => row.value.student_id === prior.value.student_id &&
          row.value.task_id === prior.value.task_id)
        changes = [update(id, { status: 'redo' }), update(op.payload.next_correction_id, {
          task_id: prior.value.task_id, student_id: prior.value.student_id,
          round: Math.max(...related.map(row => row.value.round)) + 1, status: 'required',
          due_on: op.payload.next_due_on, overdue_on: null, note: null,
        })]
        redos.set(op.op_id, changes)
      } else if (op.type === 'op.undo') {
        const [old, next] = redos.get(op.payload.target_op_id)
        if (rounds.get(old.key.correction_id).value.student_id === blockedOnUndo) {
          return makeReceipt(op, 'rejected', 'UNDO_CONFLICT', { current: undoCurrent ?? {
            reason: 'basis_changed', correction_id: next.key.correction_id, rev: 2,
            value: { status: 'required' }, actor: { name: '測試老師' }, committed_at: time,
          } })
        }
        changes = [update(next.key.correction_id, { status: 'cancelled' }),
          update(old.key.correction_id, old.prev_value)]
      } else if (op.type === 'correction.set_due') {
        changes = prior.value.due_on === op.payload.due_on ? [] : [update(id, { due_on: op.payload.due_on })]
      } else changes = [update(id, { status: 'cancelled' })]
      const receipt = makeReceipt(op, 'committed', 'OK', { changes, result: { ...outcome, noop: !changes.length } })
      saved.set(op.op_id, receipt)
      return receipt
    }
    const { correction_id: _id, ...payload } = op.payload
    const value = op.type === 'correction.require' ? { ...payload, round: 1, status: 'required' } :
      { ...prior.value, status: op.type === 'correction.confirm' ? 'confirmed' : reference.before }
    if (op.type === 'op.undo' && prior.value.student_id === blockedOnUndo) {
      return makeReceipt(op, 'rejected', 'UNDO_CONFLICT', {
        current: { reason: 'open_round_exists', value: { status: 'required' }, correction_id: randomUUID() },
      })
    }
    if (op.type === 'correction.confirm' && prior.value.student_id === rejectOnConfirm) {
      return makeReceipt(op, 'rejected', 'INVALID_TRANSITION')
    }
    const next = { entity: 'correction', key: { correction_id: id }, rev: (prior?.rev ?? 0) + 1, value }
    rounds.set(id, next)
    previous.set(op.op_id, { id, before: prior?.value.status ?? 'cancelled' })
    const change = { ...next, prev_rev: prior?.rev ?? 0, prev_value: prior?.value ?? null, last_op_id: op.op_id }
    const undo = op.type === 'op.undo' ? { target_op_id: op.payload.target_op_id, skipped: [], amount_changed: [] } : undefined
    const receipt = makeReceipt(op, 'committed', 'OK', { changes: [change], result: { ...outcome, undo } })
    saved.set(op.op_id, receipt)
    return receipt
  }

  await context.route(`${origin}/api/v2/**`, async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json: { server_time: time, ...json } })
    if (path.endsWith('/auth/pin')) {
      return reply({ pin: { status: 'set', salt: body.salt, hash: body.hash, iterations: body.iterations } })
    }
    if (path.endsWith('/read/classes')) return reply({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const full = path.endsWith('/state')
      return reply({ class_id: body.class_id, class_seq: seq, rows: [...rounds.values()],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }),
      })
    }
    if (unavailable) return route.abort()
    if (path.endsWith("/ops/lookup")) return reply({ results: body.op_ids.map(id => saved.get(id)).filter(Boolean) })
    if (path.endsWith('/ops/cancel')) {
      cancellations.push(body.op_id)
      if (dropCancel) {
        dropCancel = false
        return route.abort()
      }
      const original = saved.get(body.op_id)
      if (original) return reply({ receipt: { ...original, replayed: true } })
      return reply({ receipt: makeReceipt({ op_id: body.op_id }, 'cancelled', 'CANCELLED') })
    }
    if (!path.endsWith('/ops')) return route.abort()
    operations.push(...body.ops)
    const receipts = body.ops.map(apply)
    if (dropSubmit) {
      dropSubmit = false
      return route.abort()
    }
    return reply({ receipts, class_seq: seq })
  })
  return {
    operations,
    cancellations,
    receipt: id => saved.get(id),
    reject: (type, code) => rejections.set(type, code),
    seed: row => rounds.set(row.key.correction_id, row),
    applyFromPeer: apply,
    unavailable: value => { unavailable = value },
    blockUndo: (seat, current) => {
      blockedOnUndo = studentIdOf(seat)
      undoCurrent = current
    },
    rejectConfirm: seat => { rejectOnConfirm = studentIdOf(seat) },
    dropResponses: () => { dropSubmit = true; dropCancel = true },
  }
}

async function start(page, server, existingSeat, otherTasks = []) {
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  const tasks = [{ title, seat: existingSeat }, ...otherTasks]
  const taskIds = await page.evaluate(async titles => {
    const sample = await window.__pptTest.workPage.seedTodayTasks(titles.map(title => ({ title })))
    return sample.tasks.map(task => task.key.task_id)
  }, tasks.map(task => task.title))
  const rows = tasks.flatMap(({ seat }, index) => seat ? [sampleRound(taskIds[index], seat, 'returned')] : [])
  for (const row of rows) server.seed(row)
  await page.evaluate(rows => window.__pptTest.board.loadConfirmed({ rows, token: 'a'.repeat(64) }), rows)
  await expect(task(page)).toBeVisible()
  return taskIds[0]
}

async function record(page) {
  await button(task(page), '更多').click()
  await page.getByRole('menuitem', { name: '標記要訂正' }).click()
  const dialog = page.getByRole('dialog', { name: '標記要訂正', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

async function openTracking(page) {
  await button(task(page), '更多').click()
  await page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true }).click()
}

const seatButton = (dialog, seat) => dialog.getByRole('button', { name: new RegExp('^' + seat + ' 號 ') })

async function add(page, seats, { due, note } = {}) {
  const dialog = await record(page)
  if (due) await dialog.getByLabel('期限（選填）').fill(due)
  if (note) await dialog.getByLabel('備註（選填）').fill(note)
  await button(dialog, '反向全選').click()
  for (const seat of seats) await seatButton(dialog, seat).click()
  await button(dialog, `送出 ${seats.length} 人`).click()
  await expect(dialog).toHaveCount(0)
}

async function screenshot(page, name) {
  const directory = name.startsWith('KFB-') ? process.env.PPT_KFB_SHOTS : process.env.PPT_CORRECTION_SHOTS
  if (!directory) return
  await mkdir(directory, { recursive: true })
  await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' })
}

test.describe('訂正受控接線', () => {
  test.skip(!origin, '需要本機受控收據位址')

  test('全選與反向全選只改可勾的座號，保留已開輪與本機待送的停用狀態', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 16)
    await context.setOffline(true)
    server.unavailable(true)
    await add(page, [2])
    const dialog = await record(page)
    const before = (await inspect(page)).queue
    const seats = dialog.getByRole('button', { name: /^\d+ 號 / })
    const enabled = seats.and(dialog.locator('button:enabled'))
    const disabled = seats.and(dialog.locator('button:disabled'))
    await expect(disabled).toHaveCount(2)
    await expect(seatButton(dialog, 2)).toBeDisabled()
    await expect(seatButton(dialog, 16)).toBeDisabled()
    await expect(button(dialog, '全選')).toBeVisible({ timeout: 2000 })
    await button(dialog, '全選').click()
    await expect(enabled.and(dialog.locator('[aria-pressed="false"]'))).toHaveCount(0)
    await expect(disabled.and(dialog.locator('[aria-pressed="true"]'))).toHaveCount(0)
    await screenshot(page, 'KFB-01-記訂正全選')
    await button(dialog, '反向全選').click()
    await expect(seats.and(dialog.locator('[aria-pressed="true"]'))).toHaveCount(0)
    await expect(button(dialog, '送出')).toBeDisabled()
    await seatButton(dialog, 4).click()
    await button(dialog, '反向全選').click()
    await expect(enabled.and(dialog.locator('[aria-pressed="false"]'))).toHaveCount(1)
    await expect(seatButton(dialog, 4)).toHaveAttribute('aria-pressed', 'false')
    await expect(seatButton(dialog, 7)).toHaveAttribute('aria-pressed', 'true')
    await expect(disabled.and(dialog.locator('[aria-pressed="true"]'))).toHaveCount(0)
    await screenshot(page, 'KFB-02-記訂正反向全選')
    expect((await inspect(page)).queue).toEqual(before)
    expect(server.operations).toEqual([])
  })

  test('預設收起訂正清單，更多可逐份展開及收起，收訂正後保留結果與復原', async ({ page, context }) => {
    const server = await wire(context)
    const taskId = await start(page, server, 16, [{ title: '另一份有訂正作業', seat: 7 }, { title: '尚未訂正的作業' }])
    await page.evaluate(taskId => window.__pptTest.today.setTaskFields({ taskId, changes: { published_on: '2026-10-01' } }), taskId)
    await expect(page.locator('.ppt-today-card__name').first()).toHaveText(title)
    await expect(tracking(page)).toHaveCount(0, { timeout: 2000 })
    await screenshot(page, 'KFB-03-工作畫面預設')
    const trackingItem = page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true })
    const more = button(task(page), '更多')
    await more.click()
    await expect(trackingItem).toHaveAttribute('aria-checked', 'false')
    await page.keyboard.press('End')
    await expect(trackingItem).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(more).toBeFocused()
    await expect(tracking(page)).toHaveCount(1)
    await expect(task(page).locator('xpath=following-sibling::*[1]').locator('.ppt-correction-tracking')).toBeVisible()
    await expect(toggle(page, 16)).toBeVisible()
    await expect(toggle(page, 7)).toHaveCount(0)
    await screenshot(page, 'KFB-04-任務卡下方訂正追蹤')
    await page.setViewportSize({ width: 390, height: 820 })
    await tracking(page).scrollIntoViewIfNeeded()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    await screenshot(page, 'KFB-07-390-任務卡下方訂正追蹤')
    await page.setViewportSize({ width: 1180, height: 820 })
    await more.click()
    await expect(trackingItem).toHaveAttribute('aria-checked', 'true')
    await trackingItem.click()
    await expect(tracking(page)).toBeHidden()
    await more.click()
    await trackingItem.click()
    const addedRounds = Array.from({ length: 20 }, (_, index) => index + 1)
      .filter(seat => seat !== 16).map(seat => sampleRound(taskId, seat))
    for (const row of addedRounds) server.seed(row)
    await page.evaluate(rows => window.__pptTest.board.loadConfirmed({ rows, token: 'a'.repeat(64) }), addedRounds)
    await expect(tracking(page).locator('li')).toHaveCount(20)
    await toggle(page, 16).click()
    await button(tracking(page), '送出 1 人').click()
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
    await expect(button(result(page), '復原')).toBeInViewport({ ratio: 1 })
    await screenshot(page, 'KFB-05-送出後結果列')
    await more.click()
    await expect(trackingItem).toHaveAttribute('aria-checked', 'true')
    await trackingItem.click()
    await expect(tracking(page)).toBeHidden()
    await more.click()
    await trackingItem.click()
    await expect(button(result(page), '復原')).toBeVisible()
  })

  test('沒有任何訂正輪的任務停用訂正追蹤', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server)
    await button(task(page), '更多').click()
    const item = page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true })
    await expect(item).toBeDisabled({ timeout: 2000 })
    await expect(item).toHaveAttribute('aria-checked', 'false')
    await expect(tracking(page)).toHaveCount(0)
  })

  test('1180 寬時期限與備註在可點列框內，列間互不重疊', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 16)
    await add(page, [2, 7], { due: '2026-12-09', note: '測試備註' })
    await expect(result(page).getByText('已成立 2 筆')).toBeVisible()
    await button(result(page), '關掉').click()

    const rows = tracking(page).locator('li')
    await expect(rows).toHaveCount(3)
    const bounds = await rows.evaluateAll(items => items.map(item => {
      const button = item.querySelector('button').getBoundingClientRect()
      const meta = item.querySelector('.ppt-correction-meta')?.getBoundingClientRect()
      return { button: button.toJSON(), meta: meta?.toJSON() }
    }))
    for (const { button, meta } of bounds.slice(0, 2)) {
      expect(meta).toBeDefined()
      expect(meta.top).toBeGreaterThan(button.top)
      expect(meta.bottom).toBeLessThan(button.bottom)
      expect(meta.left).toBeGreaterThan(button.left)
      expect(meta.right).toBeLessThan(button.right)
      expect(button.height).toBeGreaterThan(bounds[2].button.height)
    }
    expect(bounds[2].meta).toBeUndefined()
    expect(bounds[0].button.bottom).toBeLessThan(bounds[1].button.top)
    expect(bounds[1].button.bottom).toBeLessThan(bounds[2].button.top)
    await rows.first().getByText('2026/12/09｜測試備註', { exact: true }).click()
    await expect(toggle(page, 2)).toHaveAttribute('aria-pressed', 'true')
  })

  test('復原路徑拋出例外時顯示復原失敗', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server)
    await add(page, [2])
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
    server.unavailable(true)
    await context.setOffline(true)
    const undo = button(result(page), '復原')
    await undo.evaluate(element => {
      element.addEventListener('click', () => {
        const entries = Object.entries
        Object.entries = object => {
          const pairs = entries(object)
          // 復原結束後更新畫面版本時拋錯，走結果元件的例外分支。
          if (pairs.length === 1 && pairs[0][0] === 'dataVersion') {
            Object.entries = entries
            throw new Error('測試：復原後更新畫面失敗')
          }
          return pairs
        }
      }, { once: true })
    })
    await undo.click()
    await expect(result(page).getByRole('alert')).toHaveText('復原失敗，請再試一次。')
  })

  test('鎖上可記訂正、收訂正及逐筆復原，一人撤不了時只計兩筆成立', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 16)
    await saveTestPin(page)
    await pinButton(pinHeader(page), '已解鎖').click()
    await expect(pinHeader(page).getByRole('button', { name: '已鎖上', exact: true })).toBeVisible()

    const dialog = await record(page)
    await expect(seatButton(dialog, 16)).toBeDisabled()
    await dialog.getByLabel('期限（選填）').fill('2026-12-09')
    await dialog.getByLabel('備註（選填）').fill('測試備註')
    await button(dialog, '反向全選').click()
    for (const seat of [2, 4, 7, 11]) await seatButton(dialog, seat).click()
    await screenshot(page, '01-記訂正座號格')
    await button(dialog, '送出 4 人').click()
    await expect(result(page).getByText('已成立 4 筆')).toBeVisible()
    await expect(result(page).getByText('已標記要訂正')).toBeVisible()
    await screenshot(page, '04-已記訂正結果列')
    await button(result(page), '關掉').click()
    await expect(result(page)).toHaveCount(0)
    await expect(toggle(page, 16)).toContainText('待看')
    await screenshot(page, '02-訂正追蹤')

    for (const seat of [2, 7, 11]) await toggle(page, seat).click()
    await expect(toggle(page, 7)).toContainText('✓ 已訂正')
    expect(server.operations.map(op => op.type)).toEqual(Array(4).fill('correction.require'))
    expect((await inspect(page)).queue).toEqual([])
    await screenshot(page, '03-收訂正勾選中')
    await button(tracking(page), '送出 3 人').click()
    await expect(result(page).getByText('訂正完成')).toBeVisible()
    await expect(result(page).getByText('已成立 3 筆')).toBeVisible()
    await screenshot(page, '05-訂正完成結果列')
    await expect(toggle(page, 7)).toHaveCount(0)
    server.blockUndo(7)
    await button(result(page), '復原').click()
    await expect(result(page).getByText('已復原 2 筆')).toBeVisible()
    await expect(toggle(page, 2)).toContainText('要訂正')
    await expect(toggle(page, 7)).toHaveCount(0)
    await expect(toggle(page, 11)).toContainText('要訂正')
    const undoOps = server.operations.filter(op => op.type === 'op.undo')
    expect(undoOps.map(op => op.payload.target_op_id)).toEqual(server.operations
      .filter(op => op.type === 'correction.confirm').map(op => op.op_id))
    await screenshot(page, '06-復原後')
    await result(page).getByRole('button', { name: /^07 .*這一筆撤不了$/ }).click()
    const blocked = page.getByRole('alertdialog', { name: '這一筆撤不了' })
    await expect(blocked.getByText('另有一輪訂正還沒結束')).toBeVisible()
    await expect(pinPrompt(page)).toHaveCount(0)
  })

  test('斷線記訂正寫入待送且禁再記，離線收訂正鎖定投影，連線續送及拒絕回退', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server)
    await context.setOffline(true)
    server.unavailable(true)
    await add(page, [2])
    await expect(toggle(page, 2)).toContainText('要訂正')
    const dialog = await record(page)
    await expect(seatButton(dialog, 2)).toBeDisabled()
    await button(dialog, '取消').click()
    await toggle(page, 2).click()
    expect((await inspect(page)).queue.map(op => op.type)).toEqual(['correction.require'])
    await button(tracking(page), '送出 1 人').click()
    await expect(toggle(page, 2)).toBeDisabled()
    await expect(toggle(page, 2)).toContainText('✓ 已訂正')
    await expect(result(page).getByText('已成立 0 筆')).toBeVisible()
    const pending = (await inspect(page)).queue
    expect(pending.map(op => op.type)).toEqual(['correction.require', 'correction.confirm'])
    expect(pending[1].expect).toEqual({ after_op: pending[0].op_id })
    expect(pending[0].payload.due_on).toBeNull()
    server.rejectConfirm(2)
    server.unavailable(false)
    await context.setOffline(false)
    await expect.poll(() => server.operations.length).toBe(2)
    await expect(toggle(page, 2)).toBeEnabled()
    await expect(toggle(page, 2)).toContainText('要訂正')
    await expect(result(page).getByText('有訂正未送出。')).toBeVisible()
    expect((await inspect(page)).attention).toMatchObject([{ op_id: pending[1].op_id, reason: 'INVALID_TRANSITION' }])
  })

  test('原操作已成立但送出與取消回應都遺失，重開後依原收據只補一筆撤銷', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server)
    server.dropResponses()
    await add(page, [2])
    await expect.poll(() => server.operations.length).toBe(1)
    const [original] = server.operations
    await expect(result(page).getByText('已成立 0 筆')).toBeVisible()
    await button(result(page), '復原').click()
    await expect.poll(() => server.cancellations.length).toBe(1)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
    await page.evaluate(async scope => {
      await window.__pptTest.studentMode.selectClass(scope)
      window.__pptTest.shell.navigate('work')
      dispatchEvent(new Event('online'))
    }, DEMO_SCOPE)
    await openTracking(page)
    await expect(result(page).getByText('已復原 1 筆')).toBeVisible({ timeout: 12_000 })
    expect(server.cancellations).toEqual([original.op_id, original.op_id])
    expect(server.operations.map(op => op.type)).toEqual(['correction.require', 'op.undo'])
    expect(server.operations[1].payload.target_op_id).toBe(original.op_id)
    await expect.poll(async () => (await inspect(page)).queue).toEqual([])
    await expect(tracking(page).getByText('目前沒有訂正')).toBeVisible()
  })
})

test('示範站用既有待送入口走記訂正和收訂正，顯示本機結果', async ({ page }) => {
  await page.goto('./?demo=1&scenario=review')
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  await expect(task(page)).toBeVisible()
  await add(page, [2])
  await expect(result(page).getByText('已標記要訂正')).toBeVisible()
  await toggle(page, 2).click()
  await button(tracking(page), '送出 1 人').click()
  await expect(result(page).getByText('訂正完成')).toBeVisible()
  await expect(result(page).getByText('已成立 0 筆')).toBeVisible()
  expect((await inspect(page, DEMO_REVIEW_SCOPE)).queue.map(op => op.type)).toEqual(['correction.require', 'correction.confirm'])
})

const roundMore = (page, seat, round = 1) => tracking(page).getByRole('button', {
  name: new RegExp('更多.*' + String(seat).padStart(2, '0') + '.*第 ' + round + ' 輪'),
})

async function roundAction(page, seat, action, round) {
  await roundMore(page, seat, round).click()
  await expect(page.getByRole('menuitem', { name: '復原「已交回」' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: action, exact: true }).click()
  return page.getByRole('dialog', { name: action, exact: true })
}

test.describe('訂正退回與改期', () => {
  for (const [width, nextDue] of [[1180, '2026-12-15'], [820, ''], [390, '2026-12-16']]) {
    test(`${width} 寬走一次收件、退回、改期及清空`, async ({ page, context }) => {
      const server = await wire(context)
      await page.setViewportSize({ width, height: 820 })
      const taskId = await start(page, server)
      await add(page, [2], { due: '2026-12-04', note: '測試備註' })
      await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
      await toggle(page, 2).click()
      expect(server.operations.map(op => op.type)).toEqual(['correction.require'])
      await button(tracking(page), '送出 1 人').click()
      await expect(result(page).getByText('訂正完成', { exact: true })).toBeVisible()
      const opener = roundMore(page, 2)
      await expect(opener).toBeVisible()
      await opener.focus()
      await page.keyboard.press('Space')
      await expect(page.getByRole('menuitem', { name: '退回重訂', exact: true })).toBeFocused()
      await page.keyboard.press('Enter')
      const redo = page.getByRole('dialog', { name: '退回重訂', exact: true })
      const nextDate = redo.getByLabel('下一輪期限（可空白）')
      await expect(nextDate).toBeFocused()
      await expect(nextDate).toHaveValue('')
      await page.keyboard.press('Escape')
      await expect(redo).toHaveCount(0)
      await expect(opener).toBeFocused()
      expect(server.operations.map(op => op.type)).toEqual(['correction.require', 'correction.confirm'])
      await roundAction(page, 2, '退回重訂')
      if (nextDue) await nextDate.fill(nextDue)
      await screenshot(page, `L12-${width}-退回`)
      await button(redo, '退回重訂').click()
      await expect(result(page).getByText('退回重訂', { exact: true })).toBeVisible()
      await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
      const [recorded, , sent] = server.operations
      expect(server.operations.map(op => op.type)).toEqual(['correction.require', 'correction.confirm', 'correction.redo'])
      expect(sent).toMatchObject({ expect: { rev: 2 },
        payload: { correction_id: recorded.payload.correction_id, next_due_on: nextDue || null } })
      expect(Object.keys(sent.payload).sort()).toEqual(['correction_id', 'next_correction_id', 'next_due_on'])
      const nextId = sent.payload.next_correction_id
      expect(server.receipt(sent.op_id).changes).toMatchObject([
        { key: { correction_id: recorded.payload.correction_id }, value: { status: 'redo', due_on: '2026-12-04' } },
        { key: { correction_id: nextId }, value: { task_id: taskId, student_id: studentIdOf(2),
          round: 2, status: 'required', due_on: nextDue || null, note: null, overdue_on: null } },
      ])
      await expect(tracking(page).getByText('已退回', { exact: true })).toBeVisible()
      const due = await roundAction(page, 2, '改期限', 2)
      const date = due.getByLabel('期限（可空白）', { exact: true })
      await expect(date).toHaveValue(shownDate(nextDue))
      await expect(date).toBeFocused()
      await date.fill('2026-12-20')
      await screenshot(page, `L12-${width}-改期`)
      await button(due, '儲存變更').click()
      await expect(result(page).getByText('改期限', { exact: true })).toBeVisible()
      await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
      expect(server.operations.at(-1)).toMatchObject({ type: 'correction.set_due', expect: { rev: 1 },
        payload: { correction_id: nextId, due_on: '2026-12-20' } })
      await roundAction(page, 2, '改期限', 2)
      await expect(date).toHaveValue('2026/12/20')
      await button(due, '清空期限').click()
      expect(server.operations).toHaveLength(4)
      await expect(date).toHaveValue('')
      await button(due, '儲存變更').click()
      await expect.poll(() => server.operations.length).toBe(5)
      await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
      expect(server.operations.at(-1)).toMatchObject({ type: 'correction.set_due', expect: { rev: 2 },
        payload: { correction_id: nextId, due_on: null } })
      await expect(button(result(page), '復原')).toHaveCount(0)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
      const targets = [roundMore(page, 2, 2)]
      await roundAction(page, 2, '改期限', 2)
      await expect(date).toHaveValue('')
      targets.push(date, button(due, '清空期限'), button(due, '取消'), button(due, '儲存變更'))
      for (const target of targets) {
        const bounds = await target.boundingBox()
        expect(bounds.width).toBeGreaterThanOrEqual(44)
        expect(bounds.height).toBeGreaterThanOrEqual(44)
      }
      await button(due, '取消').click()
      expect(server.operations).toHaveLength(5)
    })
  }

  test('舊交回可退回，關掉結果後仍以原證據復原兩輪', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 7)
    await openTracking(page)
    await expect(toggle(page, 7)).toContainText('待看')
    const redo = await roundAction(page, 7, '退回重訂')
    await expect(redo.getByText(/第 1 輪，已交回/)).toBeVisible()
    await button(redo, '退回重訂').click()
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
    await button(result(page), '關掉').click()
    await expect(result(page)).toHaveCount(0)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
    await page.evaluate(async scope => {
      await window.__pptTest.studentMode.selectClass(scope)
      window.__pptTest.shell.navigate('work')
    }, DEMO_SCOPE)
    await openTracking(page)
    await button(tracking(page), '復原退回重訂').click()
    await expect(result(page).getByText('已復原 1 筆')).toBeVisible()
    const [original, undo] = server.operations
    expect(undo).toMatchObject({ type: 'op.undo', payload: { target_op_id: original.op_id } })
    expect(server.receipt(undo.op_id).changes).toMatchObject([
      { key: { correction_id: original.payload.next_correction_id }, value: { status: 'cancelled' } },
      { key: { correction_id: original.payload.correction_id }, value: { status: 'returned' } },
    ])
    await expect(toggle(page, 7)).toContainText('待看')
    const cancelled = tracking(page).locator(`[data-tracking-round="${original.payload.next_correction_id}"]`)
    await expect(cancelled).toContainText('已取消')
    await button(cancelled, '7 號 測試07').click()
    const passport = page.getByRole('dialog', { name: '7 號 測試07', exact: true })
    const history = passport.locator(`[data-correction-id="${original.payload.next_correction_id}"]`)
    await expect(history).toHaveAttribute('data-correction-status', 'cancelled')
    await expect(history.getByRole('status')).toHaveText('已取消這一輪。')
    await expect(history.getByLabel('改狀態')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(button(cancelled, '7 號 測試07')).toBeFocused()
    const again = await roundAction(page, 7, '退回重訂')
    await button(again, '退回重訂').click()
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
    const last = server.operations.at(-1)
    expect(last.payload.correction_id).toBe(original.payload.correction_id)
    expect(server.receipt(last.op_id).changes[1].value.round).toBe(3)
    await button(result(page), '關掉').click()
    await button(tracking(page), '復原退回重訂').click()
    await expect(result(page).getByText('已復原 1 筆')).toBeVisible()
    expect(server.operations.at(-1).payload.target_op_id).toBe(last.op_id)
  })

  test('同一姓名與座號在兩份作業出現，才用所開作業的輪次改期限', async ({ page, context }) => {
    const server = await wire(context)
    const first = await start(page, server, 7, [{ title: '測試作業2', seat: 7 }])
    const secondCard = page.locator('.ppt-today-card').filter({ hasText: '測試作業2' })
    await button(secondCard, '更多').click()
    await page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true }).click()
    const opener = tracking(page).getByRole('button', { name: /更多.*07.*測試作業2.*第 1 輪/ })
    await opener.focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: '退回重訂' })).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('menuitem', { name: '改期限' })).toBeFocused()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: '改期限' })
    await expect(dialog.getByText('測試作業2', { exact: true })).toBeVisible()
    const date = dialog.getByLabel('期限（可空白）', { exact: true })
    await expect(date).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(button(dialog, '清空期限')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(date).toBeFocused()
    await date.fill('2026-12-20')
    await button(dialog, '儲存變更').click()
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
    expect(server.operations).toHaveLength(1)
    const [sent] = server.operations
    expect(server.receipt(sent.op_id).changes[0].value).toMatchObject({
      student_id: studentIdOf(7), due_on: '2026-12-20',
    })
    expect(server.receipt(sent.op_id).changes[0].value.task_id).not.toBe(first)
  })

  test('退回已成立但送出與取消回應遺失，重整只補一次兩輪復原', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 7)
    await openTracking(page)
    server.dropResponses()
    const redo = await roundAction(page, 7, '退回重訂')
    await button(redo, '退回重訂').click()
    await expect.poll(() => server.operations.length).toBe(1)
    const [original] = server.operations
    await expect(result(page).getByText('退回重訂待送')).toBeVisible()
    await button(result(page), '復原退回重訂').click()
    await expect.poll(() => server.cancellations.length).toBe(1)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
    await page.evaluate(async scope => {
      await window.__pptTest.studentMode.selectClass(scope)
      window.__pptTest.shell.navigate('work')
      dispatchEvent(new Event('online'))
    }, DEMO_SCOPE)
    await openTracking(page)
    await expect(result(page).getByText('已復原 1 筆')).toBeVisible({ timeout: 12_000 })
    expect(server.cancellations).toEqual([original.op_id, original.op_id])
    expect(server.operations.map(op => op.type)).toEqual(['correction.redo', 'op.undo'])
    expect(server.operations[1].payload.target_op_id).toBe(original.op_id)
    expect(server.receipt(server.operations[1].op_id).changes.map(change => change.key.correction_id))
      .toEqual([original.payload.next_correction_id, original.payload.correction_id])
    await expect.poll(async () => (await inspect(page)).queue).toEqual([])
    await expect(toggle(page, 7)).toContainText('待看')
  })

  test('退回復原受阻可定位現行輪或開取消確認，導航零寫入', async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 7)
    await openTracking(page)
    const redo = await roundAction(page, 7, '退回重訂')
    await button(redo, '退回重訂').click()
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
    server.blockUndo(7)
    await button(result(page), '復原退回重訂').click()
    const trigger = result(page).getByRole('button', { name: /這一筆撤不了$/ })
    await trigger.click()
    const issue = page.getByRole('alertdialog', { name: '這一筆撤不了' })
    await expect(issue.getByText('後來被改過，原本的動作是訂正')).toBeVisible()
    await expect(issue.getByText(/測試老師/)).toBeVisible()
    await expect(button(issue, '退回重訂')).toHaveCount(0)
    await button(issue, '關掉').click()
    await expect(trigger).toBeFocused()
    await trigger.click()
    await button(issue, '取消再記一輪').click()
    const cancel = page.getByRole('alertdialog', { name: '退回這一輪已扣的分？' })
    await expect(cancel).toBeVisible()
    await button(cancel, '取消').click()
    expect(server.operations.map(op => op.type)).toEqual(['correction.redo', 'op.undo'])
    await expect(toggle(page, 7)).toContainText('要訂正')
    await page.locator('[data-sync-kind]').click()
    const panel = page.getByRole('dialog', { name: '連線與待送', exact: true })
    const panelTrigger = button(panel, '這一筆撤不了')
    await panelTrigger.click()
    await expect(issue.getByText('後來被改過，原本的動作是訂正')).toBeVisible()
    await expect(issue.getByText(/測試老師/)).toBeVisible()
    await expect(button(issue, '取消再記一輪')).toBeVisible()
    await button(issue, '關掉').click()
    await expect(panelTrigger).toBeFocused()
    expect(server.operations.map(op => op.type)).toEqual(['correction.redo', 'op.undo'])
  })

  for (const choice of ['退分', '不退分', '取消', 'Esc']) {
    test(`從訂正追蹤取消這一輪選擇 ${choice}`, async ({ page, context }) => {
      const server = await wire(context)
      await start(page, server, 7)
      await openTracking(page)
      await roundAction(page, 7, '取消這一輪')
      const dialog = page.getByRole('alertdialog', { name: '退回這一輪已扣的分？' })
      await expect(dialog).toBeVisible()
      if (choice === 'Esc') await page.keyboard.press('Escape')
      else await button(dialog, choice).click()
      await expect(dialog).toHaveCount(0)
      if (choice === '退分' || choice === '不退分') {
        await expect.poll(() => server.operations.length).toBe(1)
        expect(server.operations[0]).toMatchObject({
          type: 'correction.cancel', payload: { reverse_effects: choice === '退分' },
        })
      } else {
        expect(server.operations).toEqual([])
        expect((await inspect(page)).queue).toEqual([])
        await expect(roundMore(page, 7)).toBeFocused()
      }
    })
  }

  for (const [type, label, submit, code] of [
    ['correction.redo', '退回重訂', '退回重訂', 'INVALID_TRANSITION'],
    ['correction.set_due', '改期限', '儲存變更', 'STALE_STATE'],
  ]) {
    test(`${label} 離線入列並鎖定，復線拒收只留一筆需處理`, async ({ page, context }) => {
      const server = await wire(context)
      await start(page, server, 7)
      await openTracking(page)
      await context.setOffline(true)
      server.unavailable(true)
      const form = await roundAction(page, 7, label)
      await form.locator('[data-date-field] input').fill('2026-12-20')
      await button(form, submit).click()
      await expect(result(page).getByText(label + '待送')).toBeVisible()
      const [queued] = (await inspect(page)).queue
      expect(queued.type).toBe(type)
      await expect(type === 'correction.redo' ? roundMore(page, 7, 2) : toggle(page, 7)).toBeDisabled()
      server.reject(type, code)
      server.unavailable(false)
      await context.setOffline(false)
      await expect(result(page).getByText(/需要處理/)).toBeVisible()
      await expect(toggle(page, 7)).toBeEnabled()
      expect(server.operations.map(op => op.op_id)).toEqual([queued.op_id])
      expect((await inspect(page)).attention).toMatchObject([{ op_id: queued.op_id, reason: code }])
      await page.locator('[data-sync-kind]').click()
      const panel = page.getByRole('dialog', { name: '連線與待送', exact: true })
      await expect(panel.getByRole('heading', { name: '需要處理 1 則', exact: true })).toBeVisible()
      const detail = panel.locator('.ppt-delivery-details').filter({ hasText: '測試07' })
      await expect(detail).toContainText('測試作業1')
      await expect(detail).toContainText(label)
      if (code === 'STALE_STATE') await expect(detail).toContainText('訂正狀態已更新。')
      await expect(button(detail, '仍要改')).toHaveCount(0)
      await button(detail, '知道了').click()
      await expect.poll(async () => (await inspect(page)).attention).toEqual([])
      expect(server.operations.map(op => op.op_id)).toEqual([queued.op_id])
    })
  }
})

test('普通示範冷開可退回及清空並重載確認，沒有後端請求', async ({ page }) => {
  const requests = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url())
  })
  const card = page.locator('.ppt-today-card').filter({ hasText: '數學習作 p.12' })
  async function open() {
    const entry = button(page.locator('.ppt-map-topbar'), '進入小鎮')
    if (await entry.isVisible()) await entry.click()
    await expect(card).toBeVisible()
    await button(card, '更多').click()
    await page.getByRole('menuitemcheckbox', { name: '訂正追蹤' }).click()
  }
  await page.goto('./?demo=1')
  await expect(button(page.locator('.ppt-map-topbar'), '進入小鎮')).toBeVisible()
  await open()
  const redo = await roundAction(page, 7, '退回重訂')
  await redo.getByLabel('下一輪期限（可空白）').fill('2026-12-20')
  await button(redo, '退回重訂').click()
  await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
  const due = await roundAction(page, 7, '改期限', 2)
  const date = due.getByLabel('期限（可空白）', { exact: true })
  await expect(date).toHaveValue('2026/12/20')
  await button(due, '清空期限').click()
  await button(due, '儲存變更').click()
  await expect(result(page).getByText('改期限', { exact: true })).toBeVisible()
  await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
  await page.reload()
  await expect(button(page.locator('.ppt-map-topbar'), '進入小鎮')).toBeVisible()
  await open()
  await expect(tracking(page).getByText('已退回', { exact: true })).toBeVisible()
  await roundAction(page, 7, '改期限', 2)
  await expect(date).toHaveValue('')
  expect((await inspect(page)).queue).toEqual([])
  expect(requests).toEqual([])
})

test('跨頁退回先成立，本機拒收後仍可用對方原收據復原', async ({ page, context }) => {
  const server = await wire(context)
  await start(page, server, 7)
  await openTracking(page)
  const redo = await roundAction(page, 7, '退回重訂')
  server.reject('correction.redo', 'INVALID_TRANSITION')
  await button(redo, '退回重訂').click()
  await expect(result(page).getByText('需要處理')).toBeVisible()
  const [rejected] = server.operations
  const peerOp = { ...rejected, op_id: randomUUID(), payload: {
    ...rejected.payload, next_correction_id: randomUUID(),
  } }
  server.reject('correction.redo', null)
  const receipt = server.applyFromPeer(peerOp)
  await page.evaluate(({ changes, peerOp, seq }) => window.__pptTest.board.loadConfirmed({
    rows: changes, operations: [{ ...peerOp, class_seq: seq }], class_seq: seq,
  }), { changes: receipt.changes, peerOp, seq: receipt.class_seq })
  await button(result(page), '關掉').click()
  await expect(tracking(page).getByText('已退回', { exact: true })).toBeVisible()
  await button(tracking(page), '復原退回重訂').click({ timeout: 5000 })
  await expect(result(page).getByText('已復原 1 筆')).toBeVisible()
  expect(server.operations.map(op => [op.type, op.payload.target_op_id]))
    .toEqual([['correction.redo', undefined], ['op.undo', peerOp.op_id]])
  await expect(toggle(page, 7)).toContainText('待看')
})

for (const [type, action, submit] of [
  ['correction.redo', '退回重訂', '退回重訂'],
  ['correction.set_due', '改期限', '儲存變更'],
]) {
  test(`${action} 離線重整後沿原編號成立，待送時無法接續更改`, async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 7)
    await openTracking(page)
    const form = await roundAction(page, 7, action)
    await form.locator('[data-date-field] input').fill('2026-12-20')
    server.unavailable(true)
    await context.setOffline(true)
    await button(form, submit).click()
    await expect(result(page).getByText(action + '待送')).toBeVisible()
    const [queued] = (await inspect(page)).queue
    const wasRedo = type === 'correction.redo'
    expect(queued.type).toBe(type)
    // 保持後端斷線，讓瀏覽器能讀取本機前端頁面。
    await context.setOffline(false)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
    await page.evaluate(async scope => {
      await window.__pptTest.studentMode.selectClass(scope)
      window.__pptTest.shell.navigate('work')
    }, DEMO_SCOPE)
    await openTracking(page)
    await expect(result(page).getByText(action + '待送')).toBeVisible()
    const seat = roundMore(page, 7, wasRedo ? 2 : 1)
    await expect(seat).toBeDisabled()
    expect((await inspect(page)).queue.map(op => op.op_id)).toEqual([queued.op_id])
    expect(server.operations).toEqual([])
    server.unavailable(false)
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible({ timeout: 12_000 })
    expect(server.operations.map(op => op.op_id)).toEqual([queued.op_id])
    expect(server.receipt(queued.op_id).changes.at(-1).value.due_on).toBe('2026-12-20')
    await expect(seat).toBeEnabled()
    await expect.poll(async () => (await inspect(page)).queue).toEqual([])
  })
}

for (const [state, reason] of [
  [{ notCreated: true }, '這個班沒有建成，不能再記'],
  [{ classSummary: { status: 'archived' }, classSummaryRev: 8 }, '這個班已封存，不能再記'],
]) {
  test(`${reason}時，已開改期保留日期及輪次證據`, async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 7)
    await openTracking(page)
    const form = await roundAction(page, 7, '改期限')
    const date = form.getByLabel('期限（可空白）', { exact: true })
    await date.fill('2026-12-20')
    const original = await inspect(page)
    await page.evaluate(({ state, scope }) => window.__pptTest.studentMode.setClassState(state, scope), { state, scope: DEMO_SCOPE })
    await expect(form.getByText(reason, { exact: true })).toBeVisible()
    await expect(date).toHaveValue('2026/12/20')
    await expect(date).toBeDisabled()
    await expect(button(form, '儲存變更')).toBeDisabled()
    await date.press('Enter')
    await page.keyboard.press('Escape')
    await expect(tracking(page)).toBeVisible()
    expect((await inspect(page)).queue).toEqual(original.queue)
    expect(server.operations).toEqual([])
  })
}

test('另一分頁先改輪次版本及切班時，未送出的改期表單零寫入', async ({ page, context }) => {
  const server = await wire(context)
  const taskId = await start(page, server, 7)
  await openTracking(page)
  const form = await roundAction(page, 7, '改期限')
  const correctionId = await toggle(page, 7).locator('..').getAttribute('data-tracking-round')
  const date = form.getByLabel('期限（可空白）', { exact: true })
  await date.fill('2026-12-20')
  const external = sampleRound(taskId, 7, 'returned')
  external.key.correction_id = correctionId
  external.value.due_on = '2026-12-28'
  external.rev = 2
  server.seed(external)
  await page.evaluate(row => window.__pptTest.board.loadConfirmed({ rows: [row], class_seq: 2 }), external)
  await button(form, '儲存變更').click()
  await expect(form.getByRole('alert')).toHaveText('訂正狀態已更新。')
  await expect(date).toHaveValue('2026/12/20')
  expect((await inspect(page)).queue).toEqual([])
  expect(server.operations).toEqual([])
  await page.keyboard.press('Escape')
  await roundAction(page, 7, '改期限')
  await expect(date).toHaveValue('2026/12/28')
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope),
    { ...DEMO_SCOPE, classId: 'b4c91230-3a45-4e3f-b894-d265901ac8be' })
  await expect(form).toHaveCount(0)
  expect((await inspect(page, DEMO_SCOPE)).queue).toEqual([])
  expect(server.operations).toEqual([])
})

for (const canViewRound of [true, false]) {
  test(`另有開輪擋住復原：${canViewRound ? '看輪次定位到原列' : '沒有可用路只顯示目前不能回復'}`, async ({ page, context }) => {
    const server = await wire(context)
    await start(page, server, 7)
    await openTracking(page)
    const redo = await roundAction(page, 7, '退回重訂')
    await button(redo, '退回重訂').click()
    await expect(result(page).getByText('已成立 1 筆')).toBeVisible()
    const target = server.operations[0].payload.next_correction_id
    server.blockUndo(7, {
      reason: 'open_round_exists', correction_id: canViewRound ? target : randomUUID(),
      value: { status: 'required' }, actor: { name: '測試老師' }, committed_at: new Date().toISOString(),
    })
    await button(result(page), '復原退回重訂').click()
    const trigger = result(page).getByRole('button', { name: /這一筆撤不了$/ })
    await trigger.click()
    const issue = page.getByRole('alertdialog', { name: '這一筆撤不了' })
    await expect(issue.getByText('另有一輪訂正還沒結束')).toBeVisible()
    await expect(issue.getByText(/測試老師/)).toBeVisible()
    if (canViewRound) {
      await button(issue, '看輪次').click()
      await expect(tracking(page).locator(`[data-tracking-round="${target}"]`)).toBeFocused()
    } else {
      await expect(issue.getByText('目前不能回復')).toBeVisible()
      await expect(button(issue, '看輪次')).toHaveCount(0)
      await button(issue, '不復原').click()
      await expect(trigger).toBeFocused()
    }
    expect(server.operations.map(op => op.type)).toEqual(['correction.redo', 'op.undo'])
    await expect(toggle(page, 7)).toContainText('要訂正')
  })
}

test.describe('空座號學生的訂正畫面', () => {
  test.use({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

  async function openSeatTracking(page, context, makeRounds = () => []) {
    const server = await wire(context)
    const { enterCorrectionCheckin, todayCard, title } = await import('./correction-checkin-fixture.js')
    const { taskId } = await enterCorrectionCheckin(page)
    const rounds = makeRounds(taskId)
    for (const row of rounds) server.seed(row)
    await page.evaluate(async rows => {
      const { plaza, board } = window.__pptTest
      await plaza.updateStudent(7, { seat_number: null })
      await board.loadConfirmed({ rows, token: 'a'.repeat(64) })
    }, rounds)
    const more = button(todayCard(page), '更多')
    if (rounds.length) {
      await more.click()
      await page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true }).click()
    }
    return { server, taskId, title, more }
  }

  const seatRows = page => tracking(page).locator('.ppt-correction-group .ppt-correction-round')
  const selectSeat = row => row.locator('.ppt-correction-select')
  const moreRound = row => row.locator('.ppt-correction-round-actions > button')
  const duo = (taskId, status) => [3, 7].map(number => sampleRound(taskId, number, status))

  async function seatRoundAction(row, action) {
    await moreRound(row).click()
    const page = row.page()
    await page.getByRole('menuitem', { name: action, exact: true }).click()
    return page.getByRole('dialog', { name: action, exact: true })
  }

  function smallSeatfixText(root) {
    const entries = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    function collect(node, text, rectangles) {
      const size = parseFloat(getComputedStyle(node).fontSize)
      if (!text || size >= 13 || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
      const visible = Array.from(rectangles).some(box => {
        const left = Math.max(0, box.left)
        const top = Math.max(0, box.top)
        const right = Math.min(innerWidth, box.right)
        const bottom = Math.min(innerHeight, box.bottom)
        if (left >= right || top >= bottom) return false
        return [0.2, 0.5, 0.8].some(fraction => {
          const hit = document.elementFromPoint(left + (right - left) * fraction, (top + bottom) / 2)
          return hit?.contains(node) || node.contains(hit)
        })
      })
      if (visible) entries.push({ text, element: node.localName, className: node.getAttribute('class') ?? '', size })
    }
    for (let item = walker.nextNode(); item; item = walker.nextNode()) {
      const range = new Range()
      range.selectNodeContents(item)
      collect(item.parentElement, item.textContent.trim(), range.getClientRects())
    }
    for (const field of root.querySelectorAll('input:not([type="password"]), textarea, select')) {
      const text = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent : field.value || field.placeholder
      collect(field, text, field.getClientRects())
    }
    return entries
  }

  async function measureSeatfix(page, info, state, root, seatHeights = null) {
    const { writeFile } = await import('node:fs/promises')
    const { inspectHitAreas, undersizedControls } = await import('./appearance-hit-area.js')
    const { width, height } = page.viewportSize()
    const name = state + '-' + width + 'x' + height
    await expect(root).toBeVisible()
    await page.mouse.move(0, 0)
    await page.evaluate(() => document.fonts.ready)
    const small = await root.evaluate(smallSeatfixText)
    const { overlap, outside } = await page.evaluate(inspectHitAreas)
    const undersized = await root.locator('button:enabled:not([aria-disabled="true"]), input:enabled, select:enabled')
      .evaluateAll(undersizedControls)
    const horizontal = await root.evaluate(node => [document.documentElement, node].map(element => element.scrollWidth - element.clientWidth))
    const unexpectedText = (await root.innerText()).match(/\b\d{4}-\d{2}-\d{2}\b|null|undefined/g) ?? []
    const data = { state, width, height, small, overlap, outside, undersized, horizontal, unexpectedText, seatHeights }
    const json = JSON.stringify(data, null, 2) + '\n'
    await info.attach(name, { body: json, contentType: 'application/json' })
    const measurements = process.env.PPT_SEATFIX_MEASURES
    if (measurements) {
      await mkdir(measurements, { recursive: true })
      await writeFile(join(measurements, name + '.json'), json)
    }
    const shots = process.env.PPT_SEATFIX_SHOTS
    if (shots) {
      await mkdir(shots, { recursive: true })
      await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
    }
    expect.soft(overlap, name + ' 可點範圍相交').toEqual([])
    expect.soft(outside, name + ' 可點範圍超出容器').toEqual([])
    expect.soft(undersized, name + ' 可點尺寸不足').toEqual([])
    expect.soft(horizontal, name + ' 水平捲軸差').toEqual([0, 0])
    expect.soft(unexpectedText, name + ' 可見文字').toEqual([])
    if (seatHeights) expect.soft(seatHeights[0], name + ' 空座號格高').toBe(seatHeights[1])
  }

  for (const [width, height] of [[1920, 1080], [1180, 820]]) {
    test(`${width}×${height} 記訂正截圖及量測`, async ({ page }, info) => {
      await page.setViewportSize({ width, height })
      const { enterCorrectionCheckin, openCorrection } = await import('./correction-checkin-fixture.js')
      await enterCorrectionCheckin(page)
      await page.evaluate(() => window.__pptTest.plaza.updateStudent(7, { seat_number: null }))
      const dialog = await openCorrection(page)
      const seats = dialog.locator('.ppt-correction-seats button')
      await expect(seats).toHaveCount(25)
      await expect(seats.last()).toHaveAccessibleName('測試07，未交')
      await seats.last().scrollIntoViewIfNeeded()
      await expect(seats.last()).toBeInViewport({ ratio: 1 })
      await measureSeatfix(page, info, '記訂正', dialog, [
        (await seats.last().boundingBox()).height, (await seats.nth(23).boundingBox()).height,
      ])
    })

    test(`${width}×${height} 訂正追蹤截圖及量測`, async ({ page, context }, info) => {
      await page.setViewportSize({ width, height })
      await openSeatTracking(page, context, taskId => duo(taskId, 'required').map(row => ({
        ...row, value: { ...row.value, due_on: '2026-12-09', note: '測試備註' },
      })))
      const rows = seatRows(page)
      await expect(rows).toHaveCount(2)
      await expect(selectSeat(rows.last())).toHaveAccessibleName('測試07 要訂正')
      await expect(tracking(page).locator('.ppt-correction-group > .ppt-correction-meta')).toHaveText('2026/12/09｜測試備註')
      await tracking(page).scrollIntoViewIfNeeded()
      await measureSeatfix(page, info, '訂正追蹤', tracking(page))
    })
  }

  test('桌機已結束輪次、改期限、撤不了與總覽逾期截圖及量測', async ({ page, context }, info) => {
    const { server } = await openSeatTracking(page, context, taskId => {
      const ongoing = sampleRound(taskId, 3, 'required')
      const returned = sampleRound(taskId, 7, 'returned')
      const ended = sampleRound(taskId, 7, 'cancelled')
      return [ongoing, returned, ended].map(row => ({
        ...row, value: {
          ...row.value, due_on: '2026-12-09',
          ...(row.value.status === 'cancelled' ? {} : { overdue_on: '2026-12-10' }),
        },
      }))
    })
    const history = tracking(page).locator('.ppt-correction-history')
    await expect(button(history, '測試07')).toBeVisible()
    await expect(history.getByText('2026/12/09', { exact: true })).toBeVisible()
    await history.scrollIntoViewIfNeeded()
    await measureSeatfix(page, info, '已結束輪次', history)
    const empty = seatRows(page).last()
    const form = await seatRoundAction(empty, '改期限')
    await expect(form.locator('.ppt-correction-round-form p').nth(1)).toHaveText('測試07｜第 1 輪，已交回')
    await measureSeatfix(page, info, '改期限', form)
    await button(form, '取消').click()
    await page.locator('[data-ppt-function="tasks"]').click()
    const overview = page.getByRole('dialog', { name: '任務總覽', exact: true })
    await overview.getByRole('tab', { name: '訂正', exact: true }).click()
    await expect(overview.locator('.ppt-task-overview__corrections > div > small'))
      .toHaveText(['3 號 測試03 · 逾期', '測試07 · 逾期'])
    await measureSeatfix(page, info, '總覽訂正逾期', overview)
    await button(overview, '關閉').click()
    const redo = await seatRoundAction(empty, '退回重訂')
    await button(redo, '退回重訂').click()
    await expect(result(page).getByText('已成立 1 筆', { exact: true })).toBeVisible()
    const op = server.operations.find(item => item.type === 'correction.redo')
    server.blockUndo(7, {
      reason: 'basis_changed', correction_id: op.payload.next_correction_id, rev: 2, value: { status: 'required' },
      actor: { name: '測試老師' }, committed_at: '2026-12-01T14:05:09.000Z',
    })
    await button(result(page), '復原退回重訂').click()
    await button(result(page), '測試07｜這一筆撤不了').click()
    const blocked = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
    await expect(blocked.locator('dd').last()).toHaveText('測試老師 12/1 22:05')
    await measureSeatfix(page, info, '撤不了', blocked)
    await button(blocked, '關掉').click()
  })

  test('改期限與退回重訂表單省略空座號，保留有座號人名行', async ({ page, context }) => {
    await openSeatTracking(page, context, taskId => duo(taskId, 'returned'))
    const rows = seatRows(page)
    await expect(rows).toHaveCount(2)
    for (const action of ['改期限', '退回重訂']) {
      for (const [index, name] of [[0, '03　測試03'], [1, '測試07']]) {
        const form = await seatRoundAction(rows.nth(index), action)
        const line = form.locator('.ppt-correction-round-form p').nth(1)
        await expect(line).toBeVisible()
        expect(await line.textContent()).toBe(name + '｜第 1 輪，已交回')
        await button(form, '取消').click()
      }
    }
  })

  test('訂正追蹤更多鈕只為有座號的學生顯示座號', async ({ page, context }) => {
    const { title } = await openSeatTracking(page, context, taskId => duo(taskId, 'required'))
    const rows = seatRows(page)
    await expect(rows).toHaveCount(2)
    await expect(moreRound(rows.first())).toHaveAccessibleName(`更多，03 測試03，${title}，第 1 輪`)
    await expect(moreRound(rows.last())).toHaveAccessibleName(`更多，測試07，${title}，第 1 輪`)
  })

  test('記錄後的追蹤空座號列在末端，保留座號格與有座號的名稱及 Tab 順序', async ({ page, context }) => {
    const { more, server } = await openSeatTracking(page, context)
    await more.click()
    await page.getByRole('menuitem', { name: '標記要訂正', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '標記要訂正', exact: true })
    await button(dialog, '反向全選').click()
    for (const name of ['3 號 測試03，未交', '測試07，未交']) await button(dialog, name).click()
    await button(dialog, '送出 2 人').click()
    await expect(result(page).getByText('已成立 2 筆', { exact: true })).toBeVisible()
    expect(server.operations.map(op => op.payload.student_id)).toEqual([studentIdOf(3), studentIdOf(7)])
    const rows = seatRows(page)
    await expect(rows).toHaveCount(2)
    await expect(selectSeat(rows.first())).toHaveAccessibleName('03 測試03 要訂正')
    await expect(selectSeat(rows.last())).toHaveAccessibleName('測試07 要訂正')
    await expect(rows.first().locator('.ppt-correction-seat')).toHaveText('03')
    await expect(rows.last().locator('.ppt-correction-seat')).toHaveText('')
    await selectSeat(rows.first()).focus()
    await page.keyboard.press('Tab')
    await expect(moreRound(rows.first())).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(selectSeat(rows.last())).toBeFocused()
    expect(await tracking(page).innerText()).not.toMatch(/null|undefined/)
  })

  test('訂正完成落點、護照標題與已結束不能點的姓名省略空座號', async ({ page, context }) => {
    await openSeatTracking(page, context, taskId => duo(taskId, 'required'))
    const rows = seatRows(page)
    await expect(rows).toHaveCount(2)
    for (const row of await rows.all()) await selectSeat(row).click()
    await button(tracking(page), '送出 2 人').click()
    await expect(result(page).getByText('已成立 2 筆', { exact: true })).toBeVisible()
    const destinations = tracking(page).locator('nav').getByRole('button')
    await expect(destinations).toHaveText(['03 測試03｜訂正完成', '測試07｜訂正完成'])
    for (const [index, name] of [[0, '3 號 測試03'], [1, '測試07']]) {
      await destinations.nth(index).click()
      const passport = page.getByRole('dialog', { name, exact: true })
      await expect(passport).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(passport).toHaveCount(0)
    }
    await button(result(page), '關掉').click()
    await expect(tracking(page).locator('.ppt-correction-ended > div > span:first-child'))
      .toHaveText(['03 測試03', '測試07'])
  })

  test('已結束可點姓名與護照標題省略空座號', async ({ page, context }) => {
    await openSeatTracking(page, context, taskId => duo(taskId, 'cancelled'))
    const nameButtons = tracking(page).locator('.ppt-correction-ended > div:first-child > button')
    await expect(nameButtons).toHaveText(['3 號 測試03', '測試07'])
    for (const [index, name] of [[0, '3 號 測試03'], [1, '測試07']]) {
      await nameButtons.nth(index).click()
      const passport = page.getByRole('dialog', { name, exact: true })
      await expect(passport).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(passport).toHaveCount(0)
    }
  })

  test('退回復原受阻按鈕省略空座號並保留有座號的名稱', async ({ page, context }) => {
    const { server } = await openSeatTracking(page, context, taskId => duo(taskId, 'returned'))
    for (const [number, name] of [[3, '03 測試03'], [7, '測試07']]) {
      const redo = await seatRoundAction(seatRows(page).filter({ hasText: '測試0' + number }), '退回重訂')
      await button(redo, '退回重訂').click()
      await expect(result(page).getByText('已成立 1 筆', { exact: true })).toBeVisible()
      server.blockUndo(number)
      await button(result(page), '復原退回重訂').click()
      await expect(result(page).locator('.ppt-correction-conflict')).toHaveAccessibleName(name + '｜這一筆撤不了')
      await button(result(page), '關掉').click()
    }
  })

  test('共同期限、個別期限與已結束期限顯示斜線日期', async ({ page, context }) => {
    const { server } = await openSeatTracking(page, context, taskId => {
      const active = duo(taskId, 'required').map(row => ({
        ...row, value: { ...row.value, due_on: '2026-12-09', note: '測試備註' },
      }))
      const ended = sampleRound(taskId, 7, 'cancelled')
      return [...active, { ...ended, value: { ...ended.value, due_on: '2026-12-20' } }]
    })
    const root = tracking(page)
    await expect.soft(root.locator('.ppt-correction-group > .ppt-correction-meta')).toHaveText('2026/12/09｜測試備註')
    await expect(root.locator('.ppt-correction-select .ppt-correction-meta')).toHaveCount(0)
    await expect.soft(root.locator('.ppt-correction-ended > div:first-child > span').last()).toHaveText('2026/12/20')

    const form = await seatRoundAction(seatRows(page).last(), '改期限')
    await form.getByLabel('期限（可空白）', { exact: true }).fill('2026/12/10')
    await button(form, '儲存變更').click()
    await expect(result(page).getByText('已成立 1 筆', { exact: true })).toBeVisible()
    expect(server.operations.map(op => op.payload.due_on)).toEqual(['2026-12-10'])
    await expect(root.locator('.ppt-correction-group > .ppt-correction-meta')).toHaveCount(0)
    await expect.soft(root.locator('.ppt-correction-select .ppt-correction-meta'))
      .toHaveText(['2026/12/09｜測試備註', '2026/12/10｜測試備註'])
  })

  test('退回復原受阻使用裝置時間，沒有時間時保留姓名', async ({ page, context }) => {
    const { server } = await openSeatTracking(page, context, taskId => duo(taskId, 'returned'))
    const actor = { name: '測試老師' }
    for (const [index, number] of [3, 7].entries()) {
      const redo = await seatRoundAction(seatRows(page).filter({ hasText: '測試0' + number }), '退回重訂')
      await button(redo, '退回重訂').click()
      await expect(result(page).getByText('已成立 1 筆', { exact: true })).toBeVisible()
      const op = server.operations.filter(item => item.type === 'correction.redo').at(-1)
      const committedAt = server.receipt(op.op_id).committed_at
      if (index === 0) server.blockUndo(number)
      else server.blockUndo(number, {
        reason: 'basis_changed', correction_id: op.payload.next_correction_id, rev: 2,
        value: { status: 'required' }, actor,
      })
      const localTime = await page.evaluate(iso => {
        const date = new Date(iso)
        const hour = String(date.getHours()).padStart(2, '0')
        const minute = String(date.getMinutes()).padStart(2, '0')
        return `${date.getMonth() + 1}/${date.getDate()} ${hour}:${minute}`
      }, committedAt)
      await button(result(page), '復原退回重訂').click()
      await result(page).locator('.ppt-correction-conflict').click()
      const issue = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
      await expect(issue.locator('dt').last()).toHaveText('誰改的')
      await expect.soft(issue.locator('dd').last()).toHaveText(index === 0 ? actor.name + ' ' + localTime : actor.name)
      await button(issue, '關掉').click()
      await button(result(page), '關掉').click()
    }
  })

  test('訂正完成的復原受阻只顯示名字', async ({ page, context }) => {
    await openSeatTracking(page, context, taskId => duo(taskId, 'required'))
    await selectSeat(seatRows(page).last()).click()
    await button(tracking(page), '送出 1 人').click()
    await expect(result(page).getByText('已成立 1 筆', { exact: true })).toBeVisible()
    const committedAt = '2026-12-01T14:05:09.000Z'
    await page.route(`${origin}/api/v2/ops`, async route => {
      const ops = route.request().postDataJSON()?.ops
      if (!ops?.length || ops.some(op => op.type !== 'op.undo')) return route.fallback()
      await route.fulfill({ json: {
        server_time: committedAt, class_seq: 3, receipts: ops.map(op => ({
          op_id: op.op_id, replayed: false, status: 'rejected', code: 'UNDO_CONFLICT',
          class_seq: null, committed_at: null, changes: [], warnings: [],
          result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
          current: { reason: 'basis_changed', actor: { name: '測試老師' }, committed_at: committedAt },
        })),
      } })
    })
    await button(result(page), '復原').click()
    await result(page).locator('.ppt-correction-conflict').click()
    const issue = page.getByRole('alertdialog', { name: '這一筆撤不了', exact: true })
    await expect(issue.locator('dt').last()).toHaveText('誰改的')
    await expect(issue.locator('dd').last()).toHaveText('測試老師')
  })
})
