import { expect } from '@playwright/test'
import { DEMO_SCOPE, DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

export { DEMO_SCOPE, DEMO_ROWS, studentIdOf }
export const DAY = '2026-11-15'
export const NOW = '2026-11-15T01:00:00.000Z'
export const FIRST = studentIdOf(1)
export const SECOND = studentIdOf(2)
export const SIZE = [[1180, 820], [1440, 900], [390, 844], [1024, 768], [820, 1180]]
export const row = (entity, key, value, rev = 1) => ({ entity, key, value, rev })
export const task = (id, title, due_on) => row('task', { task_id: id }, { title, due_on, published_on: due_on, task_type: '作業' })
export const submission = (task_id, status, student_id = FIRST, assigned = true) => row('submission', { task_id, student_id }, { status, assignment_active: assigned })
export const item = (item_id, product_name, status = 'held', student_id = FIRST) => row('inventory_item', { item_id },
  { student_id, product_name, product_icon: '🎫', status })
export const EFFECTS = [{ effect_id: 'legacy-missing', student_id: FIRST, task_id: 'legacy', status: 'legacy_unresolved' }]
export const STREAM = [{
  op_id: 'old-use', type: 'inventory.use', payload: { item_id: 'used-a' }, class_seq: 1,
  actor_kind: 'teacher', committed_at: '2025-06-06T16:10:00.000Z', client_time: '2025-06-06T16:10:00.000Z',
}]
export const SAMPLE = [
  task('math', '數學習作 p.12', DAY), task('language', '國語習作第 3 課', DAY),
  task('history', '社會習作 p.3', '2026-11-05'), task('legacy', '訂正自然習作', '2026-10-28'),
  task('personal', '個別任務', DAY), submission('personal', 'pending', FIRST, false),
  submission('math', 'on_time'), submission('history', 'missing'), submission('legacy', 'missing'),
  item('held-a', '換座位券'), item('held-b', '換座位券'), item('used-a', '鉛筆', 'used'), item('held-other', '貼紙', 'held', SECOND),
  row('job', { job_id: 'librarian' }, { title: '圖書整理', assignee_ids: [FIRST] }),
  row('group', { group_key: 'A' }, { name: '海風小隊' }, 2),
]
export const student = (seat, patch, rev = 2) => {
  const entry = DEMO_ROWS.find(row => row.key.student_id === studentIdOf(seat) && row.entity === 'student')
  return { ...entry, rev, value: { ...entry.value, ...patch } }
}

export const passport = page => page.locator('[role="dialog"]').filter({ has: page.locator('.ppt-passport') })
export const compact = page => page.getByRole('alertdialog')
export const button = (scope, name) => scope.getByRole('button', { name, exact: true })
export const tab = (page, name) => passport(page).getByRole('tab', { name, exact: true })
export const taskRow = (page, id) => passport(page).locator('[data-task-id="' + id + '"]')
export const itemButton = (page, id) => passport(page).locator('button[data-item-id="' + id + '"]')
export const queue = page => page.evaluate(() => window.__pptTest.passport.queue())

export async function enter(page, { rows = SAMPLE, effects = EFFECTS, token, operations = STREAM } = {}) {
  await page.clock.setFixedTime(new Date(NOW))
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.passport))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(args => window.__pptTest.passport.load(args), { rows, effects, token, operations })
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

export async function openCard(page, seat = 1) {
  const card = page.locator('.ppt-plaza-card').filter({ has: page.locator('.ppt-plaza-card__seat', { hasText: new RegExp('^' + seat + '$') }) }).first()
  await card.click()
  await expect(tab(page, '任務')).toBeVisible()
}

export async function revealBackpack(page) {
  const summary = passport(page).locator('.ppt-passport-summary')
  if (await summary.isVisible() && await summary.getAttribute('aria-expanded') === 'false') await summary.click()
}
