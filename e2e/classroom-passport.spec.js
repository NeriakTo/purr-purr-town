import { expect, test } from '@playwright/test'
import { assignment, openClassroomPassport } from './classroom-fixture.js'
import { passport, tab, taskRow } from './passport-fixture.js'

test.use({ timezoneId: 'Asia/Taipei' })

for (const [width, height, left] of [[1920, 1080, 300], [1830, 974, 300], [1180, 820, 270]]) {
  test(`${width} 寬護照任務、存摺與編輯沿用共用外觀`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openClassroomPassport(page)
    const dialog = passport(page)
    const job = taskRow(page, 'synthetic')
    const total = dialog.locator('.ppt-passport-assets__total')
    await expect(total.locator('dt, dd')).toHaveText(['星星幣', '1,520'])
    expect(await total.evaluate(node => {
      const amount = node.querySelector('dd').getBoundingClientRect()
      const unit = node.querySelector('dt').getBoundingClientRect()
      const space = Number.parseFloat(getComputedStyle(node).columnGap)
      return [amount.right < unit.left, unit.left - amount.right === space]
    })).toEqual([true, true])
    await expect(dialog.locator('.ppt-passport-assets__breakdown :is(dt, dd)'))
      .toHaveText(['🍪貓餅乾', '1', '🐟小魚乾', '5', '💎剩餘星星幣', '20'])
    await expect(job.getByRole('heading', { name: assignment, exact: true })).toHaveCSS('font-size', '15px')
    await expect(job.locator('.ppt-look-tag')).toHaveCSS('font-size', '13px')
    const selected = job.getByRole('button', { name: '準時', pressed: true, exact: true })
    await expect(selected).toHaveCSS('background-color', 'rgb(234, 246, 238)')
    await expect(selected).toHaveCSS('border-top-width', '2px')
    await expect(selected).toHaveCSS('border-top-color', 'rgb(47, 125, 82)')
    await expect(selected).toHaveCSS('box-shadow', 'rgba(47, 125, 82, 0.16) 0px 0px 0px 4px, rgba(62, 50, 35, 0.06) 0px 1px 2px 0px')
    await expect(selected).toHaveCSS('font-weight', '700')
    expect(await selected.locator('.ppt-look-sel-check').evaluate(node => [node.offsetWidth, node.offsetHeight])).toEqual([16, 16])
    const choices = await job.getByRole('button').evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node)
      return [style.fontSize, style.borderTopWidth, style.backgroundColor, getComputedStyle(node, '::after').transform]
    }))
    expect(choices).toEqual([
      ['14px', '1px', 'rgb(255, 255, 255)', 'none'], ['14px', '2px', 'rgb(234, 246, 238)', 'none'],
      ...Array.from({ length: 5 }, () => ['14px', '1px', 'rgb(255, 255, 255)', 'none']),
    ])
    for (const name of ['任務', '存摺與操作', '編輯資料']) {
      await tab(page, name).click()
      await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true')
      await expect(dialog.locator('.ppt-passport-side')).toHaveCSS('width', left + 'px')
      await expect(dialog.getByRole('tabpanel')).toHaveCSS('font-size', '14px')
      if (name === '存摺與操作') {
        const transaction = dialog.locator('[data-transaction-id="manual"]')
        await expect(transaction).toHaveCSS('min-height', '52px')
        await expect(transaction.getByRole('button', { name: '更正', exact: true })).toHaveCSS('border-radius', '999px')
        await expect(dialog.getByRole('textbox', { name: '原因', exact: true })).not.toHaveAttribute('placeholder')
      }
      if (name === '編輯資料') {
        const panel = dialog.getByRole('tabpanel')
        await expect(panel.getByLabel('村民姓名', { exact: true })).toHaveCSS('height', '44px')
        await expect(panel.locator('input[type="radio"][name="enrollment"]')).toHaveCount(4)
      }
    }
  })
}

test('存摺空白保留原標題及核准的第一筆提示', async ({ page }) => {
  await openClassroomPassport(page, 2)
  await tab(page, '存摺與操作').click()
  await expect(passport(page).getByText('尚無交易紀錄', { exact: true })).toBeVisible()
  await expect(passport(page).getByText('從上方「快速操作」或「手動調整」記第一筆', { exact: true })).toBeVisible()
})
