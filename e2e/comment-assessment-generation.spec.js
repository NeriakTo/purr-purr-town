import { expect, test } from '@playwright/test'
import { button, commentRow, enter, expand, open } from './comments-fixture.js'

for (const laterType of ['comment_assessment.save', 'comment.save']) {
  test(`晚到結果後收到 ${laterType}，依評語版號決定是否展示建議稿`, async ({ page }) => {
    const api = await enter(page, { connected: true, generation: true, comments: [commentRow(1, { observation: '測試觀察' })] })
    const root = await open(page)
    await expand(root)
    api.updateFromAnotherDevice('comment_assessment.save', 1, { respect_1: '完全符合' })
    await button(root, '幫我寫').click()
    await expect.poll(() => api.requests.length).toBe(1)
    const [request] = api.requests
    expect(request).toMatchObject({ type: 'comment.request_generation', expect: { rev: 1 } })
    const comment = root.getByLabel('評語', { exact: true })
    await comment.fill('測試編輯中的文字')
    await comment.evaluate(node => node.setSelectionRange(2, 2))
    api.finish(request, { comment: '測試晚到評語', motto: '測試晚到箴言' })
    api.updateFromAnotherDevice(laterType, 1,
      laterType === 'comment.save' ? { comment: '測試他機評語' } : { respect_1: '待改進' })
    await page.clock.runFor(5200)
    await expect(button(root, '幫我寫')).toBeEnabled()
    await expect(button(root, '用建議稿')).toHaveCount(laterType === 'comment.save' ? 0 : 1)
    await expect(comment).toHaveValue('測試編輯中的文字')
    expect(await comment.evaluate(node => node.selectionStart)).toBe(2)
    expect(api.requests).toHaveLength(1)
  })
}
