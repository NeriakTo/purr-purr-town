import process from 'node:process'
import { expect, test } from '@playwright/test'
import { DEMO_ROWS } from '../src/revamp/testing/demo/demo-class.js'
import { button, clickCommentEntry, commentRow, dialogOf, enter, expand, inspect, open, semester, shot } from './comments-fixture.js'

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

const guidance = '評語可以請小野寫，寫好後從小野的對話複製，貼進學生的評語欄存檔。'
const disabledMessage = '評語產生功能尚未啟用'
const classRow = DEMO_ROWS.find(row => row.entity === 'class')

async function expectGenerationHidden(root) {
  for (const label of ['全班一鍵生成', '停止生成', '幫我寫', disabledMessage, '連線後才能產生評語']) {
    await expect(root.getByText(label, { exact: true })).toHaveCount(0)
  }
  await expect(root.locator('[aria-label="生成進度"]')).toHaveCount(0)
}

for (const width of [1180, 820, 390]) {
  test(`${width} 預設只提示貼回評語，展開學生不溢出`, async ({ page }) => {
    await enter(page, { width, connected: true, comments: [
      commentRow(1, { observation: '測試觀察' }), commentRow(2, { generation_status: 'generating' }),
    ] })
    await page.route(new URL('/api/v2/read/classes', process.env.PPT_BACKEND_ORIGIN).href, route =>
      route.fulfill({ json: {
        classes: [{ class_id: classRow.key.class_id, value: classRow.value, rev: classRow.rev, class_seq: 2, last_export_at: null }],
        server_time: '2026-12-01T00:00:00Z', comment_quick_tags: [],
      } }))
    const root = await open(page)
    await expand(root)
    await expectGenerationHidden(root)
    await expect(button(root, /測試02/)).toContainText('生成中')
    const hint = root.getByText(guidance, { exact: true })
    await expect(hint).toHaveCount(1)
    await expect(hint).toBeVisible()
    expect(await hint.textContent()).toBe(guidance)
    await expect(button(root, '編輯')).toBeEnabled()
    await shot(page, root, '過渡展開')
  })
}

test('展開、編輯、存檔和切學期都不送出或排隊生成', async ({ page }) => {
  const api = await enter(page, { connected: true, comments: [
    commentRow(1, { observation: '測試觀察' }), commentRow(1, { observation: '上學期觀察' }, '114-1'),
  ] })
  const root = await open(page)
  await expand(root)
  await expectGenerationHidden(root)
  const observation = root.getByLabel('觀察紀錄', { exact: true })
  await observation.fill('測試存檔後切學期')
  await observation.press('Tab')
  await expect.poll(() => api.requests.map(op => op.type)).toEqual(['comment.save'])
  expect((await inspect(page)).queue.map(op => op.type)).not.toContain('comment.request_generation')
  await root.getByRole('combobox', { name: '學期', exact: true }).selectOption('114-1')
  await expect(observation).toHaveCount(0)
  await expand(root)
  await expect(observation).toHaveValue('上學期觀察')
  expect(api.requests.map(op => op.type)).toEqual(['comment.save'])
  expect((await inspect(page)).queue.map(op => op.type)).not.toContain('comment.request_generation')
})

test('依提示貼入兩行評語，只送一次且逐字存檔', async ({ page }) => {
  const initial = commentRow(1, { observation: '測試觀察' })
  const api = await enter(page, { connected: true, comments: [initial, commentRow(1, {}, '114-1')] })
  const root = await open(page)
  await expect(root.getByText(guidance, { exact: true })).toBeVisible()
  await expand(root)
  const comment = root.getByLabel('評語', { exact: true })
  const draft = '能清楚說明小組的做法。\n願意聽同學把話說完。'
  await comment.click()
  // 一次插入兩行文字，走瀏覽器的 input 事件，避免依賴執行環境的系統剪貼簿。
  await page.keyboard.insertText(draft)
  await expect(comment).toHaveValue(draft)
  await comment.press('Tab')
  await expect.poll(() => api.requests.map(({ type, payload }) => ({ type, payload })))
    .toEqual([{ type: 'comment.save', payload: { ...initial.key, comment: draft } }])
  await expect.poll(async () => (await inspect(page)).queue).toHaveLength(0)
  const term = root.getByRole('combobox', { name: '學期', exact: true })
  await term.selectOption('114-1')
  await expect(comment).toHaveCount(0)
  await term.selectOption(semester)
  await expand(root)
  await expect(comment).toHaveValue(draft)
  expect(api.requests).toHaveLength(1)
})

test('離線讀取失敗後重試，生成入口仍不在畫面', async ({ page }) => {
  await enter(page, { comments: [commentRow(1, { observation: '測試觀察' })] })
  await page.evaluate(() => {
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'confirmedRows' && window.__commentReadBlocked) {
        throw new DOMException('測試失敗', 'InvalidStateError')
      }
      return getAll.apply(this, args)
    }
    window.__commentReadBlocked = true
  })
  await clickCommentEntry(page)
  const root = dialogOf(page)
  await expect(root.getByText('讀取評語失敗')).toBeVisible()
  await page.evaluate(() => { window.__commentReadBlocked = false })
  await button(root, '再試一次').click()
  await expand(root)
  await expect(root.getByLabel('觀察紀錄', { exact: true })).toHaveValue('測試觀察')
  await expectGenerationHidden(root)
})

test('示範保留建議稿與採用按鈕，隱藏生成停用訊息', async ({ page }) => {
  await enter(page, { demo: true })
  const root = await open(page)
  await expand(root, '測試04')
  await expect(root.getByText(disabledMessage, { exact: true })).toHaveCount(0)
  await expect(root.getByRole('heading', { name: '建議稿', exact: true })).toBeVisible()
  await expect(root.getByText('測試04 閱讀時會記下疑問，試著用自己的話說出段落重點。')).toBeVisible()
  const adopt = button(root, '用建議稿')
  await expect(adopt).toBeEnabled()
  await adopt.scrollIntoViewIfNeeded()
  await shot(page, root, '示範建議稿')
})

test('未建班有學生時省略貼回評語提示', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const hint = root.getByText(guidance, { exact: true })
  await expect(hint).toBeVisible()
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
  await expect(root.getByText('這個班沒有建成，不能再記')).toBeVisible()
  await expect(hint).toHaveCount(0)
})

test('已建班的空名冊省略貼回評語提示', async ({ page }) => {
  await enter(page)
  const root = await open(page)
  const hint = root.getByText(guidance, { exact: true })
  await expect(hint).toBeVisible()
  const { rows } = await inspect(page)
  const transferred = rows.filter(row => row.entity === 'student').map(row => ({
    ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'transferred' },
  }))
  await page.evaluate(rows => window.__pptTest.board.loadConfirmed({ class_seq: 3, rows }), transferred)
  await expect(root.getByText('尚無學生資料')).toBeVisible()
  await expect(hint).toHaveCount(0)
})
