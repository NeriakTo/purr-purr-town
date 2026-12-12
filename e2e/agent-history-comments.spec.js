import { expect, test } from '@playwright/test'
import { batchId, enterCommentHistory, standardMembers } from './agent-history-comments-fixture.js'
import { button, expand, openClassroomHistory } from './agent-history-classroom-fixture.js'

test('三種評語紀錄可前往更正，摘要與控制項名稱不帶原值或新值', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await enterCommentHistory(page)
  const root = await openClassroomHistory(page)
  const card = await expand(root, batchId)
  for (const action of ['改評語', '解除鎖定評語', '改評量']) {
    const row = card.getByRole('row', { name: new RegExp('^1號 測試01 ' + action + ' ') })
    await expect(row.getByText('可更正', { exact: true })).toBeVisible()
    await expect(button(row, '前往更正：1號 測試01 ' + (action === '改評量' ? '評量' : '評語'))).toBeVisible()
  }
  await expect(root.getByRole('button', { name: /^撤銷/ })).toHaveCount(0)
  await expect(root.getByRole('table', { name: '前後值' })).toHaveCount(0)
  for (const { changes } of standardMembers) for (const { before, after } of changes) {
    for (const value of [before, after].filter(value => typeof value === 'string' && value)) {
      await expect(root).not.toContainText(value.slice(0, 30))
      await expect(root.getByRole('button', { name: new RegExp(value.slice(0, 30)) })).toHaveCount(0)
    }
  }
})
