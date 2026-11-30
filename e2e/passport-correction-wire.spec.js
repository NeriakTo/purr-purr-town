import process from 'node:process'
import { expect, test } from '@playwright/test'
import { button, compact, DEMO_SCOPE, enter, FIRST, NOW, openCard, passport, queue, SECOND, submission, task } from './passport-fixture.js'

const origin = process.env.PPT_BACKEND_ORIGIN
const result = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
const round = (id, status, number = 1, student = FIRST, taskId = 'task-1') => ({
  entity: 'correction', key: { correction_id: id }, rev: status === 'confirmed' ? 3 : 2,
  value: { student_id: student, task_id: taskId, status, round: number, due_on: null, note: null },
})
const section = (page, id = 'round-1') => passport(page).locator('[data-correction-id="' + id + '"]')

test.use({ viewport: { width: 1180, height: 820 }, timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

async function setup(page, context, { status = 'confirmed', before = 'required', conflict, withReceipt = true,
  extra = [], withSubmission = true } = {}) {
  const own = round('round-1', status)
  const operations = status === 'confirmed' ? [{
    op_id: 'confirm-round-1', type: 'correction.confirm', payload: { correction_id: 'round-1' },
    class_seq: 3, actor_kind: 'teacher', committed_at: NOW, client_time: NOW,
  }] : []
  const rows = [task('task-1', '測試作業1', '2026-11-15'), task('task-2', '測試作業2', '2026-11-15'),
    ...(withSubmission ? [submission('task-1', 'on_time')] : []), own,
    round('other-student', 'required', 1, SECOND), round('other-task', 'required', 1, FIRST, 'task-2'), ...extra]
  const sent = []
  let rejection = conflict
  let seq = 5
  let lastChanges = []
  const original = {
    status: 'committed', code: 'OK', op_id: 'confirm-round-1', op_type: 'correction.confirm',
    class_seq: 3, committed_at: NOW, changes: [{ ...own, prev_rev: 2, prev_value: { ...own.value, status: before } }],
    warnings: [], result,
  }
  await context.route('**/api/v2/**', async route => {
    const path = new URL(route.request().url())
    if (path.origin !== origin) return route.abort()
    const reply = body => route.fulfill({ json: { server_time: NOW, ...body } })
    const body = route.request().postDataJSON()
    if (path.pathname.endsWith('/read/classes')) return reply({ classes: [] })
    if (path.pathname.endsWith('/read/state') || path.pathname.endsWith('/read/changes')) {
      const full = path.pathname.endsWith('/state')
      return reply({ class_id: DEMO_SCOPE.classId, class_seq: seq, legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { rows, transactions: { items: [], next: null }, operations: { items: operations, next: null } } :
          { full: false, since_seq: body.since_seq, rows: seq > body.since_seq ? lastChanges : [],
            transactions: [], operations: operations.filter(op => op.class_seq > body.since_seq) }),
      })
    }
    if (path.pathname.endsWith('/ops/lookup')) return reply({ results: body.op_ids.map(id =>
      withReceipt && id === original.op_id ? original : { op_id: id, status: 'unknown' }) })
    if (!path.pathname.endsWith('/ops')) return route.abort()
    const receipts = body.ops.map(op => {
      sent.push(op)
      const current = rejection === 'open_round_exists' ? {
        reason: rejection, correction_id: 'round-2', value: { status: 'required' },
      } : { reason: rejection, correction_id: 'round-1', value: own.value }
      if (rejection) return { op_id: op.op_id, status: 'rejected', replayed: false,
        code: op.type === 'op.undo' ? 'UNDO_CONFLICT' : 'STALE_STATE', current,
        committed_at: null, class_seq: null, changes: [], warnings: [], result,
      }
      const nextStatus = { 'op.undo': before, 'correction.cancel': 'cancelled', 'correction.confirm': 'confirmed' }[op.type]
      const prev_value = own.value
      const prev_rev = own.rev
      own.value = { ...own.value, status: nextStatus }
      own.rev++
      own.last_op_id = op.op_id
      lastChanges = [{ ...own }]
      operations.push({ ...op, class_seq: ++seq, actor_kind: 'teacher', committed_at: NOW })
      return { op_id: op.op_id, status: 'committed', code: 'OK', replayed: false, committed_at: NOW,
        class_seq: seq, changes: [{ ...own, prev_value, prev_rev }], warnings: [], result,
      }
    })
    return reply({ receipts, class_seq: seq })
  })
  await enter(page, { rows, operations, token: 'a'.repeat(64) })
  await openCard(page)
  return { sent, reject(reason) { rejection = reason } }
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
      await button(current, '更多').click({ timeout: 4000 })
      await current.getByRole('menuitem', { name: '取消這一輪' }).click()
      const dialog = compact(page).filter({ hasText: '退回這一輪已扣的分？' })
      await expect(button(dialog, '取消')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      expect(server.sent).toEqual([])
      await button(current, '更多').click()
      await current.getByRole('menuitem', { name: '取消這一輪' }).click()
      await button(dialog, refund ? '退分' : '不退分').click()
      await expect(current.getByRole('status')).toContainText('已取消這一輪。')
      await expect(current).toHaveAttribute('data-correction-status', 'cancelled')
      expect(server.sent.map(({ type, payload, expect: basis }) => ({ type, payload, basis }))).toEqual([{
        type: 'correction.cancel', payload: { correction_id: 'round-1', reverse_effects: refund }, basis: { rev: 2 },
      }])
    })
  }
}

test('另有未結束的輪次時只帶路到現有輪', async ({ page, context }) => {
  const server = await setup(page, context, { conflict: 'open_round_exists', extra: [round('round-2', 'required', 2)] })
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  const dialog = compact(page).filter({ hasText: '另有一輪訂正還沒結束' })
  await expect(dialog).toBeVisible()
  await button(dialog, '看輪次').click()
  await expect(section(page, 'round-2').getByRole('heading')).toBeFocused()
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
  await button(dialog, '關掉').click()
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  await expect(current.getByRole('status')).toContainText('沒存成')
  expect(server.sent.map(op => op.type)).toEqual(['op.undo'])
})

test('離線只知原動作也可排隊，拒絕後解除待送並保留現值', async ({ page, context }) => {
  const server = await setup(page, context, { withReceipt: false, before: 'returned' })
  await context.setOffline(true)
  const current = await choose(page)
  await button(current, '儲存狀態').click()
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  await expect(current.getByRole('status')).toContainText('待送')
  await expect(current.getByLabel('改狀態')).toBeDisabled()
  expect((await queue(page)).pending.map(op => op.type)).toEqual(['op.undo'])
  server.reject('basis_changed')
  await context.setOffline(false)
  const dialog = compact(page).filter({ hasText: '後來被改過，原本的動作是訂正' })
  await expect(dialog).toBeVisible()
  await button(dialog, '關掉').click()
  await expect(current.getByRole('status')).not.toContainText('待送')
  await expect(current).toHaveAttribute('data-correction-status', 'confirmed')
  expect((await queue(page)).attention).toMatchObject([{ code: 'UNDO_CONFLICT' }])
})
