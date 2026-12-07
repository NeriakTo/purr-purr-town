import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test('MCP 文件說明選填點收旗標、撤回指派與取消數', () => {
  const guide = readFileSync(new URL('./README.md', import.meta.url), 'utf8')
  expect(guide).not.toMatch(/一律檢查是否有待審提議|proposal_pending/)
  expect(guide).toContain('可帶 `only_if_no_proposal: true`')
  expect(guide).toContain('同值點收保留待確認提議')
  expect(guide).toContain('撤銷讓繳交列變成不參與時，相關學生待確認點收會結束')
  expect(guide).toContain('點收、單筆撤銷與整批撤銷成立時，收據的 `result.cancelled_proposal_count`')
})

test('資料庫文件將小野點收的提議檢查列為選填', () => {
  const guide = readFileSync(new URL('../../db-v2/README.md', import.meta.url), 'utf8')
  expect(guide).toContain('小野可選填 `only_if_no_proposal: true`')
})
