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

for (const width of [1180, 820]) {
  test(width + ' 發布選部分的座號按鈕顯示姓名', async ({ page }) => {
    await prepare(page, width)
    await openPartial(page)
    const option = button(publish(page), '7 號 測試07')
    await expect(option).toHaveText('07 測試07')
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
  })

  test(width + ' 記訂正的座號按鈕顯示姓名', async ({ page }) => {
    await prepare(page, width)
    await seed(page, [{ title: '測試訂正名單' }])
    const dialog = await chooseFromMenu(page, '測試訂正名單', '記訂正')
    const option = button(dialog, '7 號 測試07')
    await expect(option).toHaveText('07 測試07')
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
  })
}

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
})

test('班內有待送評語與量表時，兩個匯出入口先確認', async ({ page }) => {
  await enter(page, { comments: [
    schoolSetting({ grade: 4, classNum: 12 }),
    commentRow(1, { comment: '測試原評語' }),
    commentRow(1, { comment: '測試其他學期評語' }, '114-1'),
  ] })
  const root = await open(page)
  const term = root.getByRole('combobox', { name: '學期', exact: true })
  await term.selectOption('114-1')
  await expand(root)
  await root.getByRole('tab', { name: '多元表現', exact: true }).click()
  const group = root.getByRole('textbox', { name: '團體活動紀錄', exact: true })
  await group.fill('測試待送量表')
  await group.press('Tab')
  await expect.poll(async () => (await inspect(page)).queue.map(op => op.type))
    .toEqual(['comment_assessment.save'])
  await term.selectOption('114-2')
  await page.evaluate(() => window.__pptTest.v33.queue('setting.set', {
    key: 'schoolCommentClass', value: { grade: 5, classNum: 13 },
  }))
  await expand(root)
  const field = root.getByLabel('評語', { exact: true })
  await field.fill('測試待送評語')
  await field.press('Tab')
  await expect.poll(async () => (await inspect(page)).queue.map(op => op.type).sort())
    .toEqual(['comment.save', 'comment_assessment.save', 'setting.set'])
  const warning = '還有 2 筆評語修改還沒送到伺服器，現在匯出的檔不會包含這些修改'
  const confirm = page.getByRole('alertdialog', { name: warning, exact: true })
  const cancel = button(confirm, '先不要匯出')
  const proceed = button(confirm, '照現在的內容匯出')
  const more = button(root, '更多匯出選項')
  const primary = button(root, '匯出')
  await primary.click()
  await expect(confirm).toBeVisible()
  await expect(cancel).toBeFocused()
  await cancel.click()
  await expect(confirm).toHaveCount(0)
  await expect(primary).toBeFocused()

  await primary.click()
  const [schoolFile] = await Promise.all([page.waitForEvent('download'), proceed.click()])
  expect(schoolFile.suggestedFilename()).toBe('日常行為表現與導師評語匯入檔(4012).xlsx')

  await more.click()
  await expect(confirm).toBeVisible()
  await expect(cancel).toBeFocused()
  await proceed.click()
  await expect(button(root, '匯出五欄評語')).toBeVisible()
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    button(root, '匯出五欄評語').click(),
  ])
  expect(file.suggestedFilename()).toBe('測試班_114-2_評語.xlsx')
})
