import { expect } from '@playwright/test'
import { DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { active, boot, button, cardButton, intercept, signIn } from './teacher-entry-fixture.js'

export const scope = { accountId: 'test-account-01', classId: active.class_id }
export const day = '2026-12-02'
export const taskName = '測試作業01'
export const taskId = index => '00000000-0000-4000-8000-' + String(index).padStart(12, '0')
export const screen = page => page.locator('.ppt-student-mode')
export const member = (page, seat) => screen(page).locator('[data-seat="' + seat + '"]')
export const villager = (page, seat) => page.locator('[data-ppt-student="' + studentIdOf(seat) + '"]').first()
export const inspect = page => page.evaluate(value => window.__pptTest.studentMode.inspect(value), scope)

export function taskRows(index, { due = day, title = taskName, seats = [1, 2, 3, 4, 5] } = {}) {
  const id = taskId(index)
  return [
    { entity: 'task', key: { task_id: id }, value: { title, due_on: due, published_on: due, task_type: '作業', voided: false } },
    ...seats.map(seat => ({ entity: 'submission', key: { task_id: id, student_id: studentIdOf(seat) },
      value: { status: 'pending', assignment_active: true } })),
  ].map(row => ({ ...row, rev: 1 }))
}

export function proposalRow(id, task, student, status = 'pending', proposed = 'missing') {
  return { entity: 'confirmation', key: { confirmation_id: id }, rev: 1,
    value: { kind: 'leader_proposal', status, task_id: task, student_id: student, proposed_status: proposed,
      created_op_id: id, created_at: day + 'T00:00:00Z', processed_at: null, processed_op_id: null } }
}

export async function backend(context, seed = taskRows(1)) {
  const rows = new Map()
  const receipts = new Map()
  const batches = []
  const rejects = new Map()
  let sequence = 1
  let delivery
  let loseNext = false
  let unreadable = false
  const time = day + 'T00:00:00Z'
  const key = row => JSON.stringify([row.entity, row.key])
  const put = row => rows.set(key(row), row)
  const values = entity => [...rows.values()].filter(row => row.entity === entity)
  const update = (row, patch, op) => ({ ...row, value: { ...row.value, ...patch }, prev_value: row.value,
    prev_rev: row.rev, rev: row.rev + 1, last_op_id: op.op_id })
  const samePair = (value, target) => value.task_id === target.task_id && value.student_id === target.student_id
  for (const row of [...DEMO_ROWS.filter(row => row.entity !== 'class'), ...seed]) put(row)
  put({ entity: 'class', key: { class_id: active.class_id }, rev: 1, value: active.value })

  function apply(op) {
    if (receipts.has(op.op_id)) return { ...receipts.get(op.op_id), replayed: true }
    const { payload, type } = op
    expect(type).toBe('submission.set_status')
    const submission = values('submission').find(row => samePair(row.key, payload))
    const result = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
    const base = { op_id: op.op_id, op_type: type, warnings: [], replayed: false, result }
    const previous = receipts.get(op.expect.after_op)
    const expected = op.expect.rev ?? previous?.changes.find(row => row.entity === 'submission')?.rev
    const rejectKey = JSON.stringify([payload.task_id, payload.student_id])
    const rejection = rejects.get(rejectKey) ?? (!submission ? { code: 'NOT_FOUND' } :
      expected !== submission.rev ? { code: 'STALE_STATE', current: { rev: submission.rev, value: submission.value } } : null)
    rejects.delete(rejectKey)
    if (rejection) {
      const receipt = { ...base, status: 'rejected', class_seq: null, committed_at: null, changes: [], ...rejection }
      receipts.set(op.op_id, receipt)
      return receipt
    }
    const changes = []
    if (submission.value.status !== payload.status) {
      changes.push(update(submission, { status: payload.status }, op))
      const delta = 20 * (Number(submission.value.status === 'missing') - Number(payload.status === 'missing'))
      if (delta) {
        const account = values('account').find(row => row.key.student_id === payload.student_id)
        changes.push(update(account, { balance: account.value.balance + delta }, op))
      }
    }
    const receipt = { ...base, code: 'OK', status: 'committed', class_seq: ++sequence, committed_at: time, changes,
      result: { ...result, noop: changes.length === 0 } }
    changes.forEach(put)
    receipts.set(op.op_id, receipt)
    return receipt
  }

  const attach = client => intercept(client, async ({ route, path, body }) => {
    if (path === '/api/v2/ops') {
      if (delivery?.matches(body)) await delivery.promise
      batches.push(body)
      expect(body.class_id).toBe(scope.classId)
      const applied = body.ops.map(apply)
      if (loseNext) {
        loseNext = false
        unreadable = true
        await route.abort()
      } else {
        unreadable = false
        await route.fulfill({ json: { server_time: time, class_seq: sequence, receipts: applied } })
      }
      return true
    }
    if (/\/read\/(state|changes)$/.test(path) && body.class_id === scope.classId) {
      if (unreadable) {
        await route.abort()
        return true
      }
      const full = path.endsWith('/state')
      const cursor = { items: [], next: null }
      await route.fulfill({ json: { server_time: time, class_id: body.class_id, class_seq: sequence,
        rows: [...rows.values()], legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: cursor, operations: cursor }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }) } })
      return true
    }
    return false
  })
  return {
    calls: await attach(context), attach, batches, receipts,
    reject(task, seat, error) { rejects.set(JSON.stringify([task, studentIdOf(seat)]), error) },
    row(task, seat) { return values('submission').find(row => samePair(row.key, { task_id: task, student_id: studentIdOf(seat) })) },
    revise(row) { put(row); sequence++ },
    loseNext() { loseNext = true },
    hold(matches = () => true) {
      let resume
      delivery = { matches, promise: new Promise(resolve => { resume = resolve }) }
      return () => { resume(); delivery = null }
    },
  }
}

export async function work(page, { demo = false, initial = true } = {}) {
  await boot(page, demo ? '?demo=1' : '')
  if (!demo) {
    if (initial) await signIn(page)
    await cardButton(page, active.value.alias).click()
    if (!initial) {
      const gate = page.getByRole('alertdialog', { name: '輸入四位數 PIN' })
      for (const digit of '2468') await button(gate, digit).click()
    }
  }
  const enter = button(page.locator('.ppt-map-topbar'), '進入小鎮')
  const workPage = page.locator('[data-page="work"]')
  await expect(enter.or(workPage).first()).toBeVisible()
  if (await enter.isVisible()) await enter.click()
  await expect(workPage).toBeVisible()
}

export async function startStudent(page, initial = true) {
  const entry = button(page, '學生點收')
  if (!await entry.isVisible()) await button(page, '更多功能').click()
  await entry.click()
  if (initial) {
    const setup = page.getByRole('alertdialog', { name: '先設一組老師密碼' })
    await setup.getByLabel('老師密碼', { exact: true }).fill('2468')
    await setup.getByLabel('再輸入一次').fill('2468')
    await button(setup, '設好並進入').click()
  } else {
    await button(page.getByRole('alertdialog', { name: '進入學生點收？' }), '進入').click()
  }
  await expect(screen(page)).toBeVisible()
}

export async function stopStudent(page) {
  await button(screen(page), '退出').click()
  const exit = page.getByRole('alertdialog', { name: '退出學生點收' })
  await exit.getByLabel('老師密碼（4 位數）', { exact: true }).fill('2468')
  await button(exit, '確認').click()
  await expect(page.locator('[data-page="work"]')).toBeVisible()
}

export async function record(page, seat, { mode = '缺交', sent = true } = {}) {
  await screen(page).getByRole('radio', { name: mode, exact: true }).check()
  const card = member(page, seat)
  const label = mode === '收回' ? '待收' : mode
  await card.click()
  await expect(card.locator('.ppt-student-mode__status')).toHaveText(label + (sent ? '' : '，待送'))
}
