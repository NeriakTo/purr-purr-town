import { expect, test } from '@playwright/test'
import { enterPublish, field, openHistory } from './date-field-fixture.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'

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
  const period = root.locator('.ppt-history > .ppt-history__scroll > .ppt-history__period')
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
