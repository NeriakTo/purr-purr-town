import { expect, test } from '@playwright/test'
import { assessmentLabels } from '../src/revamp/comments/assessment-editor-fields.js'
import { batchId, enterCommentHistory } from './agent-history-comments-fixture.js'
import { button, expand as expandBatch, openClassroomHistory, student } from './agent-history-classroom-fixture.js'
import { assessmentRow, historicalTerm, saveType } from './comment-assessment-editor-fixture.js'
import { dialogOf, expand, inspect, open, semester } from './comments-fixture.js'

const question = assessmentLabels.respect_1
const suggestion = assessmentLabels.respect_suggestion
const changed = '這一欄已有更新，你的修改沒有存'
const tab = (root, name) => root.getByRole('tab', { name, exact: true })
const picker = root => root.getByRole('combobox', { name: '學期', exact: true })
const review = page => page.getByRole('alertdialog', { name: '需要處理', exact: true })
const queueSize = (page, n) => expect.poll(async () => (await inspect(page)).queue.length).toBe(n)

async function begin(page, { history = false } = {}) {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const flow = await enterCommentHistory(page, { rows: [
    assessmentRow(1, { respect_1: '完全符合', respect_suggestion: '合成原建議' }),
    assessmentRow(1, { group_activity: '合成歷史紀錄' }, historicalTerm),
  ] })
  let root
  if (history) {
    const summary = await openClassroomHistory(page)
    const batch = await expandBatch(summary, batchId)
    await button(batch, '前往更正：1號 測試01 評量').click()
    root = dialogOf(page)
  } else {
    root = await open(page)
    await expand(root)
    await tab(root, '行為').click()
  }
  await expect(tab(root, '行為')).toHaveAttribute('aria-selected', 'true')
  return { ...flow, root, text: root.getByRole('textbox', { name: suggestion, exact: true }),
    rate: root.getByRole('combobox', { name: question, exact: true }), issue: button(root, '要處理 1') }
}

async function checkReview(page, label, current, draft) {
  const dialog = review(page)
  await expect(dialog.getByText(changed, { exact: true })).toBeVisible()
  await expect(dialog.locator('dt, dd')).toHaveText([label, '目前的內容', current, '你的修改', draft])
  return dialog
}

test('評量文字本機過期保留草稿，對照後只重送那一鍵與新版本', async ({ page }) => {
  const flow = await begin(page, { history: true })
  const { root, text, rate, issue, sent } = flow
  await text.fill('合成老師草稿')
  await flow.sync(flow.update(saveType, { respect_1: '部分符合', respect_suggestion: '合成同步建議' }))
  await expect(rate).toHaveValue('部分符合')
  await text.blur()
  await expect(issue).toBeFocused()
  await expect(text).toHaveValue('合成老師草稿')
  await expect(root.getByText('沒有存進這台裝置', { exact: true })).toHaveCount(0)
  await queueSize(page, 0)
  expect(sent).toEqual([])
  await tab(root, '多元表現').click()
  await expect(tab(root, '行為')).toHaveAttribute('aria-selected', 'true')
  await button(root, /測試02/).click()
  await expect(text).toBeVisible()
  await picker(root).selectOption(historicalTerm)
  await expect(picker(root)).toHaveValue(semester)
  await button(root, '關閉').click()
  await button(root, '回到小野摘要').click()
  await expect(root).toBeVisible()
  await expect(text).toHaveValue('合成老師草稿')
  await issue.click()
  const dialog = await checkReview(page, suggestion, '合成同步建議', '合成老師草稿')
  await button(dialog, '仍要改').click()
  await expect.poll(() => sent.map(({ type, expect, payload }) => ({ type, expect, payload }))).toEqual([{
    type: saveType, expect: { rev: 2 },
    payload: { student_id: student(1).id, semester, respect_suggestion: '合成老師草稿' },
  }])
  await expect(dialog).toHaveCount(0)
  await expect(text).toHaveValue('合成老師草稿')
  await expect(issue).toHaveCount(0)
  await tab(root, '多元表現').click()
  await expect(tab(root, '多元表現')).toHaveAttribute('aria-selected', 'true')
  await button(root, '回到小野摘要').click()
  await expect(root).toHaveCount(0)
})

test('評分下拉本機過期可放棄草稿並顯示裝置確認的評分', async ({ page }) => {
  const flow = await begin(page)
  const { root, text, rate, issue } = flow
  await rate.focus()
  await flow.sync(flow.update(saveType, { respect_1: '部分符合', respect_suggestion: '合成同步建議' }))
  await expect(text).toHaveValue('合成同步建議')
  await rate.selectOption('待改進')
  await expect(issue).toBeFocused()
  await expect(rate).toHaveValue('待改進')
  await expect(root.getByText('沒有存進這台裝置', { exact: true })).toHaveCount(0)
  await queueSize(page, 0)
  await issue.click()
  const dialog = await checkReview(page, question, '部分符合', '待改進')
  await button(dialog, '不改了').click()
  await expect(dialog).toHaveCount(0)
  await expect(rate).toHaveValue('部分符合')
  await expect(issue).toHaveCount(0)
  await queueSize(page, 0)
  expect(flow.sent).toEqual([])
  await button(root, '關閉').click()
  await expect(root).toHaveCount(0)
})

test('評量對照開啟後再同步，重送拒絕且原草稿留存', async ({ page }) => {
  const flow = await begin(page)
  await flow.text.fill('合成老師草稿')
  await flow.sync(flow.update(saveType, { respect_1: '部分符合', respect_suggestion: '合成同步建議' }))
  await expect(flow.rate).toHaveValue('部分符合')
  await flow.text.blur()
  await flow.issue.click()
  const dialog = await checkReview(page, suggestion, '合成同步建議', '合成老師草稿')
  await flow.sync(flow.update(saveType, { respect_1: '待改進', respect_suggestion: '合成再次同步' }))
  await button(dialog, '仍要改').click()
  await expect(dialog.getByRole('alert')).toHaveText('這筆修改沒有存')
  await queueSize(page, 0)
  expect(flow.sent).toEqual([])
  await page.keyboard.press('Escape')
  await expect(flow.text).toHaveValue('合成老師草稿')
  await expect(flow.issue).toBeFocused()
  await flow.issue.click()
  await checkReview(page, suggestion, '合成再次同步', '合成老師草稿')
})
