import { expect, test } from '@playwright/test'
import { button, commentRow, enter, expand, inspect, open } from './comments-fixture.js'
import { schoolSetting } from './comment-school-fixture.js'

const seed = (page, tasks) => page.evaluate(tasks => window.__pptTest.workPage.seedTodayTasks(tasks), tasks)
const publish = page => page.locator('.ppt-today-form').filter({ has: button(page, '發布') })
const card = (page, title) => page.locator('.ppt-today-card').filter({ hasText: title })

async function prepare(page, width = 1180) {
  await page.setViewportSize({ width, height: width === 820 ? 1180 : 820 })
  await page.clock.setFixedTime(new Date('2026-12-02T10:00:00+08:00'))
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
  await page.evaluate(async () => {
    await window.__pptTest.demoClass.enter()
    window.__pptTest.shell.navigate('work')
  })
}

async function chooseFromMenu(page, title, action) {
  await button(card(page, title), '更多').click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
  return page.getByRole('dialog', { name: action, exact: true })
}

async function openPartial(page) {
  await button(page, '發布新任務').click()
  await button(publish(page), '選部分').click()
}

test.use({ timezoneId: 'Asia/Taipei' })

test('投影標明部分指派人數，且不露出名單', async ({ page }) => {
  await prepare(page)
  await seed(page, [{ title: '測試全班作業', dueOn: '2026-12-03' }])
  await openPartial(page)
  const form = publish(page)
  await form.getByLabel('任務名稱', { exact: true }).fill('測試部分作業')
  await button(form, '7 號 測試07').click()
  await button(form, '8 號 測試08').click()
  await button(form, '發布').click()
  await button(page, '投影模式').click()
  const projection = page.getByRole('dialog', { name: '投影模式' })
  const task = button(projection, /測試部分作業/)
  await expect(task).toContainText('只派給部分同學（2 位）')
  await expect(task).not.toContainText(/測試07|測試08|\b0[78]\b/)
  await expect(button(projection, '測試全班作業')).toBeVisible()
})

test('改期限後可從結果跳到新日期看到任務', async ({ page }) => {
  const title = '測試改期限'
  await prepare(page)
  await seed(page, [{ title }])
  const dialog = await chooseFromMenu(page, title, '編輯')
  await dialog.getByLabel('截止日', { exact: true }).fill('2026-12-04')
  await button(dialog, '儲存變更').click()
  await expect(card(page, title)).toHaveCount(0)
  await expect(page.getByText('已改期限：' + title, { exact: true })).toBeVisible()
  await expect(page.getByText('截止 12/4，今天的任務裡看不到', { exact: true })).toBeVisible()
  await button(page, '跳到 12/4').click()
  await expect(card(page, title)).toBeVisible()
  await expect(button(page, '跳到 12/4')).toHaveCount(0)
  await button(page, '回到今天').click()
  await expect(card(page, title)).toHaveCount(0)
  await expect(page.getByText('已改期限：' + title, { exact: true })).toHaveCount(0)
})

test('從月曆看過新截止日後，回原日期不再顯示改期限結果', async ({ page }) => {
  const title = '測試從月曆查看新期限'
  await prepare(page)
  await seed(page, [{ title }])
  const dialog = await chooseFromMenu(page, title, '編輯')
  await dialog.getByLabel('截止日', { exact: true }).fill('2026-12-04')
  await button(dialog, '儲存變更').click()
  const result = page.getByText('已改期限：' + title, { exact: true })
  await expect(result).toBeVisible()
  await button(page, '展開月曆').click()
  const calendar = page.getByRole('dialog', { name: '月曆' })
  const dueDay = calendar.locator('button[data-date="2026-12-04"]')
  await dueDay.click()
  await expect(card(page, title)).toBeVisible()
  await expect(result).toHaveCount(0)
  await expect(calendar).toHaveCount(0)
  await expect(button(page, '展開月曆')).toBeFocused()
  await button(page, '展開月曆').click()
  await calendar.locator('button[data-date="2026-12-02"]').click()
  await expect(card(page, title)).toHaveCount(0)
  await expect(result).toHaveCount(0)
})

test('班內有待送評語與量表時顯示提示，兩個匯出入口直接下載', async ({ page }) => {
  await enter(page, { comments: [
    schoolSetting({ grade: 4, classNum: 12 }),
    commentRow(1, { comment: '測試原評語' }),
    commentRow(1, { comment: '測試其他學期評語' }, '114-1'),
  ] })
  const root = await open(page)
  const term = root.getByRole('combobox', { name: '學期', exact: true })
  const status = root.locator('.ppt-comments__exports').getByRole('status')
  const warning = count => `還有 ${count} 筆評語修改還沒送到伺服器，現在匯出的檔不會包含這些修改`
  const primary = button(root, '匯出')
  const more = button(root, '更多匯出選項')
  const fiveColumns = button(root, '匯出五欄評語')
  await expect(status).toHaveCount(0)
  await term.selectOption('114-1')
  await expand(root)
  await root.getByRole('tab', { name: '多元表現', exact: true }).click()
  const group = root.getByRole('textbox', { name: '團體活動紀錄', exact: true })
  await group.fill('測試待送量表')
  await group.press('Tab')
  await expect.poll(async () => (await inspect(page)).queue.map(op => op.type))
    .toEqual(['comment_assessment.save'])
  await expect(status).toHaveText(warning(1))
  await more.click()
  await expect(fiveColumns).toBeVisible()
  await term.selectOption('114-2')
  await page.evaluate(() => window.__pptTest.v33.queue('setting.set', {
    key: 'schoolCommentClass', value: { grade: 5, classNum: 13 },
  }))
  await expand(root)
  const field = root.getByLabel('八字箴言', { exact: true })
  await button(root, '鎖定評語').click()
  await field.fill('測試待送箴言')
  await field.press('Tab')
  await expect.poll(async () => (await inspect(page)).queue.map(op => op.type).sort())
    .toEqual(['comment.save', 'comment.set_lock', 'comment_assessment.save', 'setting.set'])
  await expect(status).toHaveText(warning(2))

  const [schoolFile] = await Promise.all([page.waitForEvent('download'), primary.click()])
  expect(schoolFile.suggestedFilename()).toBe('日常行為表現與導師評語匯入檔(4012).xlsx')

  const [file] = await Promise.all([page.waitForEvent('download'), fiveColumns.click()])
  expect(file.suggestedFilename()).toBe('測試班_114-2_評語.xlsx')

  const { queue } = await inspect(page)
  await page.evaluate(async ids => {
    for (const id of ids) await window.__pptTest.connection.discardPending(id)
  }, queue.filter(op => op.type !== 'setting.set').map(op => op.op_id))
  await expect.poll(async () => (await inspect(page)).queue.map(op => op.type)).toEqual(['setting.set'])
  await expect(status).toHaveCount(0)
})
