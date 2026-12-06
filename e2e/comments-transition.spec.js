import { expect, test } from '@playwright/test'
import { commentRow, enter, expand, open, shot } from './comments-fixture.js'

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

const guidance = '評語可以請小野寫，寫好後從小野的對話複製，貼進學生的評語欄存檔。'
const disabledMessage = '評語產生功能尚未啟用'

async function expectGenerationHidden(root) {
  for (const label of ['全班一鍵生成', '停止生成', '幫我寫', disabledMessage, '連線後才能產生評語']) {
    await expect(root.getByText(label, { exact: true })).toHaveCount(0)
  }
  await expect(root.locator('[aria-label="生成進度"]')).toHaveCount(0)
}

for (const width of [1180, 820, 390]) {
  test(`${width} 預設只提示貼回評語，展開學生不溢出`, async ({ page }) => {
    await enter(page, { width, connected: true, comments: [commentRow(1, { observation: '測試觀察' })] })
    const root = await open(page)
    await expand(root)
    await expectGenerationHidden(root)
    const hint = root.getByText(guidance, { exact: true })
    await expect(hint).toHaveCount(1)
    await expect(hint).toBeVisible()
    expect(await hint.textContent()).toBe(guidance)
    await shot(page, root, '過渡展開')
  })
}
