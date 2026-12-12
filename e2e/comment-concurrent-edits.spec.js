import { expect, test } from '@playwright/test'
import { assessmentLabels } from '../src/revamp/comments/assessment-editor-fields.js'
import { enterCommentHistory } from './agent-history-comments-fixture.js'
import { student } from './agent-history-classroom-fixture.js'
import { assessmentRow, saveType } from './comment-assessment-editor-fixture.js'
import { button, commentRow, expand, inspect, open, semester } from './comments-fixture.js'

const key = { student_id: student(1).id, semester }
const teacherComment = '合成老師未存評語'
const teacherAssessment = '合成老師離線建議'
const initialComment = '合成原評語'
const suggestionLabel = assessmentLabels.respect_suggestion
const sourceValue = root => root.getByRole('textbox', { name: '觀察紀錄', exact: true })
const commentOf = root => root.getByRole('textbox', { name: '評語', exact: true })
const commentIssue = root => button(root.locator('.ppt-comments'), '要處理 1')
const issue = page => page.getByRole('alertdialog', { name: '需要處理', exact: true })
const count = (page, expected) => expect.poll(async () => (await inspect(page)).queue.length).toBe(expected)

async function enter(page) {
  await page.setViewportSize({ width: 1830, height: 974 })
  const flow = await enterCommentHistory(page, { rows: [
    commentRow(1, { comment: initialComment, observation: '合成原觀察' }),
    assessmentRow(1, { respect_suggestion: '合成原建議' }),
  ] })
  const root = await open(page)
  await expand(root)
  return { ...flow, root }
}

async function verifyIssue(page, label, confirmed, draft) {
  const dialog = issue(page)
  await expect(dialog.getByText('這一欄已有更新，你的修改沒有存', { exact: true })).toBeVisible()
  await expect(dialog.locator('dt, dd')).toHaveText([label, '目前的內容', confirmed, '你的修改', draft])
}

test('小野先改同列觀察紀錄，評語重送只改自己的欄', async ({ page }) => {
  const flow = await enter(page)
  const comment = commentOf(flow.root)
  await comment.fill(teacherComment)
  await flow.sync(flow.update('comment.save', { observation: '合成小野新觀察' }))
  await expect(sourceValue(flow.root)).toHaveValue('合成小野新觀察')
  flow.rejectNext('comment.save')
  await comment.blur()
  await commentIssue(flow.root).click()
  await verifyIssue(page, '評語', initialComment, teacherComment)
  await button(issue(page), '仍要改').click()
  await expect.poll(() => flow.sent.map(({ type, expect, payload }) => ({ type, expect, payload }))).toEqual([
    { type: 'comment.save', expect: { rev: 1 }, payload: { ...key, comment: teacherComment } },
    { type: 'comment.save', expect: { rev: 2 }, payload: { ...key, comment: teacherComment } },
  ])
  await expect(issue(page)).toHaveCount(0)
  await count(page, 0)
  await expect(sourceValue(flow.root)).toHaveValue('合成小野新觀察')
  await expect(comment).toHaveValue(teacherComment)
})

test('小野鎖定且改評語，關窗受阻，解除鎖定後可對照草稿', async ({ page }) => {
  const flow = await enter(page)
  const comment = commentOf(flow.root)
  await comment.fill(teacherComment)
  await flow.sync(flow.update('comment.set_lock', { comment_locked: true, comment: '合成小野新評語' }))
  await expect(comment).toBeDisabled()
  await button(flow.root, '關閉').click()
  await expect(comment.locator('..').getByRole('alert')).toHaveText('沒有存進這台裝置')
  await expect(comment).toHaveValue(teacherComment)
  expect(flow.sent).toEqual([])
  await button(flow.root, '解除鎖定評語').click()
  await expect(comment).toBeEnabled()
  await expect(comment).toHaveValue(teacherComment)
  flow.rejectNext('comment.save')
  await comment.focus()
  await comment.blur()
  await commentIssue(flow.root).click()
  await verifyIssue(page, '評語', '合成小野新評語', teacherComment)
  await expect.poll(() => flow.sent.map(({ type, expect, payload }) => ({ type, expect, payload }))).toEqual([
    { type: 'comment.set_lock', expect: { rev: 2 }, payload: { ...key, comment_locked: false, motto_locked: false } },
    { type: 'comment.save', expect: { rev: 1 }, payload: { ...key, comment: teacherComment } },
  ])
})

test('離線評語與評量各保留一筆，回線拒收後都能對照', async ({ page }) => {
  const flow = await enter(page)
  flow.offline(true)
  await page.context().setOffline(true)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await commentOf(flow.root).fill(teacherComment)
  await commentOf(flow.root).blur()
  await count(page, 1)
  await flow.root.getByRole('tab', { name: '行為', exact: true }).click()
  const suggestion = flow.root.getByRole('textbox', { name: suggestionLabel, exact: true })
  await suggestion.fill(teacherAssessment)
  await suggestion.blur()
  await count(page, 2)
  expect(flow.sent).toEqual([])
  flow.update('comment.save', { comment: '合成小野線上評語' })
  flow.update(saveType, { respect_suggestion: '合成小野線上建議' })
  flow.rejectNext('comment.save')
  flow.rejectNext(saveType)
  flow.offline(false)
  await page.context().setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => flow.sent.map(({ type, expect, payload }) => ({ type, expect, payload }))).toEqual([
    { type: 'comment.save', expect: { rev: 1 }, payload: { ...key, comment: teacherComment } },
    { type: saveType, expect: { rev: 1 }, payload: { ...key, respect_suggestion: teacherAssessment } },
  ])
  await count(page, 0)
  await button(flow.root.locator('.ppt-comments__assessment'), '要處理 1').click()
  await verifyIssue(page, suggestionLabel, '合成小野線上建議', teacherAssessment)
  await page.keyboard.press('Escape')
  await flow.root.getByRole('tab', { name: '評語', exact: true }).click()
  await button(flow.root, '要處理 1').click()
  await verifyIssue(page, '評語', '合成小野線上評語', teacherComment)
})
