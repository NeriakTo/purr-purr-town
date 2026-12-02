import { expect, test } from '@playwright/test'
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
  name: new RegExp('^' + String(seat).padStart(2, '0') + ' .*(要訂正|已訂正)$'),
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
  let rejectOnConfirm = null
  let dropSubmit = false
  let dropCancel = false
  const operations = []
  const cancellations = []
  const rounds = new Map()
  const previous = new Map()
  const saved = new Map()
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
    seed: row => rounds.set(row.key.correction_id, row),
    unavailable: value => { unavailable = value },
    blockUndo: seat => { blockedOnUndo = studentIdOf(seat) },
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
  await page.getByRole('menuitem', { name: '記訂正' }).click()
  const dialog = page.getByRole('dialog', { name: '記訂正', exact: true })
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
    await rows.first().getByText('2026-12-09｜測試備註', { exact: true }).click()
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
    await expect(pinHeader(page).getByText('已鎖上', { exact: true })).toBeVisible()

    const dialog = await record(page)
    await expect(seatButton(dialog, 16)).toBeDisabled()
    await dialog.getByLabel('期限（選填）').fill('2026-12-09')
    await dialog.getByLabel('備註（選填）').fill('測試備註')
    for (const seat of [2, 4, 7, 11]) await seatButton(dialog, seat).click()
    await screenshot(page, '01-記訂正座號格')
    await button(dialog, '送出 4 人').click()
    await expect(result(page).getByText('已成立 4 筆')).toBeVisible()
    await expect(result(page).getByText('已記訂正')).toBeVisible()
    await screenshot(page, '04-已記訂正結果列')
    await button(result(page), '關掉').click()
    await expect(result(page)).toHaveCount(0)
    await expect(toggle(page, 16)).toContainText('要訂正')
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
  await expect(result(page).getByText('已記訂正')).toBeVisible()
  await toggle(page, 2).click()
  await button(tracking(page), '送出 1 人').click()
  await expect(result(page).getByText('訂正完成')).toBeVisible()
  await expect(result(page).getByText('已成立 0 筆')).toBeVisible()
  expect((await inspect(page, DEMO_REVIEW_SCOPE)).queue.map(op => op.type)).toEqual(['correction.require', 'correction.confirm'])
})
