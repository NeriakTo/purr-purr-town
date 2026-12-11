import { expect, test } from '@playwright/test'
import { enter, openCard } from './passport-fixture.js'

async function dialogAppearance(dialog) {
  return dialog.evaluate(node => {
    const { width, borderRadius, boxShadow } = getComputedStyle(node)
    const { backgroundColor, backdropFilter } = getComputedStyle(node.parentElement)
    return { width, borderRadius, boxShadow, backgroundColor, backdropFilter }
  })
}

test.use({ viewport: { width: 1830, height: 974 }, timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

test('班級總覽的類型、全員達成與今天標籤是 13 級且完整顯示', async ({ page }) => {
  await enter(page, { rows: [], effects: [], operations: [] })
  await page.evaluate(async () => {
    const { studentMode, workPage } = window.__pptTest
    const { submissions } = await workPage.seedTodayTasks([{ title: '合成自然觀察記錄練習作業' }])
    await studentMode.writeRows(submissions.slice(0, 4).map(row => ({
      ...row, rev: row.rev + 1, value: { ...row.value, status: 'on_time' },
    })))
  })
  for (const selector of ['.ppt-today-card__type', '.ppt-plaza-allok', '.ppt-journal__today']) {
    const tag = page.locator(selector).first()
    await expect(tag).toBeVisible()
    expect(await tag.evaluate(node => {
      const { fontSize, lineHeight, fontWeight, height } = getComputedStyle(node)
      return { fontSize, lineHeight, fontWeight, height, clipped: node.scrollWidth > node.clientWidth }
    })).toEqual({ fontSize: '13px', lineHeight: '18px', fontWeight: '600', height: '22px', clipped: false })
  }
})

test('護照使用新版底幕與外框，評語助手和村莊設定保留原計算樣式', async ({ page }) => {
  await enter(page, { rows: [], effects: [], operations: [] })
  const cases = [
    ['comments', '評語助手', '768px', 'rgba(23, 46, 64, 0.42)', 'none'],
    ['settings', '村莊設定', '1120px', 'rgba(62, 50, 35, 0.3)', 'blur(3px)'],
  ]
  for (const [code, name, width, backgroundColor, backdropFilter] of cases) {
    await page.evaluate(code => window.__pptTest.shell.openFunction(code), code)
    const dialog = page.getByRole('dialog', { name, exact: true })
    expect(await dialogAppearance(dialog)).toEqual({
      width, borderRadius: '20px', boxShadow: 'rgba(23, 46, 64, 0.26) 0px 8px 24px 0px',
      backgroundColor, backdropFilter,
    })
    await page.keyboard.press('Escape')
  }
  await openCard(page)
  const dialog = page.locator('.ppt-dialog:has(.ppt-passport)')
  expect(await dialogAppearance(dialog)).toEqual({
    width: '1120px', borderRadius: '20px',
    boxShadow: 'rgba(62, 50, 35, 0.06) 0px 2px 6px 0px, rgba(62, 50, 35, 0.16) 0px 18px 48px 0px',
    backgroundColor: 'rgba(62, 50, 35, 0.3)', backdropFilter: 'blur(3px)',
  })
})
