import { expect, test } from '@playwright/test'
import { enterCommentHistory } from './agent-history-comments-fixture.js'
import { button, expand, open } from './comments-fixture.js'

test('1920 評語助手不顯示舊的貼回提示或預設關閉的生成鈕', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await enterCommentHistory(page)
  const dialog = await open(page)
  await expand(dialog)
  await expect(dialog.getByText('評語可以請小野寫，寫好後從小野的對話複製，貼進學生的評語欄存檔。', { exact: true })).toHaveCount(0)
  await expect(button(dialog, '全班一鍵生成')).toHaveCount(0)
  await expect(button(dialog, '幫我寫')).toHaveCount(0)
})
