import { expect, test } from '@playwright/test'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { button, enterPublish, field, openFunction, openHistory } from './date-field-fixture.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'
import { readLogin } from './teacher-entry-fixture.js'

test.use({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })

function historyTask(id, due) {
  return {
    entity: 'task', key: { task_id: id }, rev: 1,
    value: { title: '合成任務 ' + id, task_type: '作業', due_on: due, published_on: '2026-11-24', voided: false },
  }
}

async function historyWith(page, data) {
  await page.clock.setFixedTime(new Date('2026-12-02T12:00:00Z'))
  await skipDefaultDemoTasks(page)
  await enterPublish(page)
  await page.evaluate(data => window.__pptTest.board.loadConfirmed(data), data)
  return openHistory(page)
}

test('過期任務卡片與三種日期篩選標頭顯示斜線，保留日期屬性與卡片排序', async ({ page }) => {
  const root = await historyWith(page, {
    rows: [historyTask('01', '2026-11-24'), historyTask('02', '2026-11-25'),
      historyTask('03', '2026-11-28'), historyTask('04', '2026-11-29')],
  })
  const due = root.locator('[data-history-card="04"] time')
  const period = root.locator('.ppt-history__period:not(.ppt-agent-history__scope)')
  const cards = () => root.locator('[data-history-card]').evaluateAll(items => items.map(item => item.dataset.historyCard))
  await expect(due).toHaveAttribute('datetime', '2026-11-29')
  await expect.soft(due).toHaveText('截止 2026/11/29')
  await expect(period).toHaveText('共4份作業')
  expect(await cards()).toEqual(['04', '03', '02', '01'])

  const start = field(root, '起')
  const end = field(root, '迄')
  await start.fill('2026/11/25')
  await expect.soft(period).toHaveText('2026/11/25起截止的作業，共3份')
  expect(await cards()).toEqual(['04', '03', '02'])
  await end.fill('2026/11/28')
  await expect.soft(period).toHaveText('2026/11/25到2026/11/28截止的作業，共2份')
  expect(await cards()).toEqual(['03', '02'])
  await start.fill('')
  await expect.soft(period).toHaveText('截至2026/11/28的作業，共3份')
  expect(await cards()).toEqual(['03', '02', '01'])
})

test('舊版扣分候選顯示台北日期並保留資料日期屬性', async ({ page }) => {
  const taskId = 'legacy-question-date'
  const studentId = studentIdOf(1)
  const root = await historyWith(page, {
    rows: [
      historyTask(taskId, '2026-11-29'),
      { entity: 'submission', key: { task_id: taskId, student_id: studentId }, rev: 1,
        value: { status: 'missing', assignment_active: true } },
    ],
    legacyEffects: [{
      effect_id: 'synthetic-date-effect', task_id: taskId, student_id: studentId, status: 'legacy_unresolved',
      candidates: [{ transaction_id: 'synthetic-date-deduction', reason: '合成扣分', effective_amount: -7,
        effective_at: '2026-11-27T16:00:00Z', default_listed: true }],
    }],
  })
  await button(root, '展開').click()
  await button(root, /測試01.*記成準時/).click()
  const question = page.getByRole('alertdialog', { name: '這是舊版留下的紀錄', exact: true })
  const candidateTime = question.locator('.ppt-history__candidates time')
  await expect(candidateTime).toHaveAttribute('datetime', '2026-11-28')
  await expect(candidateTime).toHaveText('2026/11/28')
})

test.describe('雲端同步到期時間', () => {
  test.use({ timezoneId: 'UTC' })

  test('UTC 裝置顯示台北時間，補零且保留到分鐘', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-01T22:05:09Z'))
    await enterPublish(page)
    const root = await openFunction(page, 'settings', '村莊設定')
    await root.getByRole('tab', { name: '雲端同步', exact: true }).click()
    const panel = root.getByRole('tabpanel', { name: '雲端同步', exact: true })
    const { expiresAt } = await readLogin(page)
    const expected = new Date(Date.parse(expiresAt) + 8 * 60 * 60 * 1000)
      .toISOString().slice(0, 16).replaceAll('-', '/').replace('T', ' ')
    await expect(panel.locator('dt', { hasText: /^到期時間$/ }).locator('+ dd')).toHaveText(expected)
  })
})
