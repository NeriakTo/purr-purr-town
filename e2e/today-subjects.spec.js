import { expect, test } from '@playwright/test'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const names = ['國語', '數學', '英語', '社會', '自然']
const button = (root, name) => root.getByRole('button', { name, exact: true })

test('科目可取消，免交名單依座號收合，重開表單後恢復預設', async ({ page }) => {
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(async () => {
    await window.__pptTest.demoClass.enter()
    window.__pptTest.shell.navigate('work')
  })
  const opener = button(page, '發布新任務')
  const form = page.locator('.ppt-today-form')
  await opener.click()
  const group = form.getByRole('radiogroup', { name: '科目（選填）', exact: true })
  const radio = name => group.getByRole('radio', { name, exact: true })
  const chosen = () => group.getByRole('radio', { checked: true })
  await expect(group.getByRole('radio')).toHaveText(names)
  await expect(chosen()).toHaveCount(0)
  await expect(form.getByText(/^(指派對象|選部分|改回全班)$/)).toHaveCount(0)
  await expect(form.getByRole('button', { name: /^不用交/ })).toHaveCount(0)
  await radio('國語').click()
  await expect(chosen()).toHaveText('國語')
  await radio('國語').click()
  await expect(chosen()).toHaveCount(0)
  await radio('國語').press('ArrowRight')
  await expect(radio('數學')).toBeFocused()
  await expect(chosen()).toHaveText('數學')
  await radio('數學').press('Space')
  await expect(chosen()).toHaveCount(0)

  await page.evaluate(async () => {
    const { plaza } = window.__pptTest
    await plaza.updateStudent(15, { exempt_subjects: ['國語', '數學'] })
    await plaza.updateStudent(7, { exempt_subjects: ['國語'] })
    await plaza.updateStudent(21, { enrollment_status: 'home_study', exempt_subjects: ['國語'] })
  })
  await expect(button(form, '不用交 1 人')).toHaveAttribute('aria-expanded', 'false')
  await radio('國語').click()
  const three = button(form, '不用交 3 人')
  const list = form.getByRole('listitem')
  await expect(three).toHaveAttribute('aria-expanded', 'false')
  await expect(list).toHaveCount(0)
  for (let round = 0; round < 2; round++) {
    await three.click()
    await expect(three).toHaveAttribute('aria-expanded', 'true')
    await expect(list).toHaveText(['07測試07國語', '15測試15國語', '21測試21在家自學'])
    await three.click()
    await expect(list).toHaveCount(0)
  }
  await radio('數學').click()
  const two = button(form, '不用交 2 人')
  await two.click()
  await expect(list).toHaveText(['15測試15數學', '21測試21在家自學'])
  await opener.click()
  await opener.click()
  await expect(chosen()).toHaveCount(0)
  await expect(button(form, '不用交 1 人')).toHaveAttribute('aria-expanded', 'false')
})

test.use({ timezoneId: 'Asia/Taipei' })

const opener = page => button(page, '發布新任務')
const form = page => page.locator('.ppt-today-form')
const submit = page => button(form(page), '發布')
const subject = (page, name) => form(page).getByRole('radio', { name, exact: true })
const field = (page, name) => form(page).getByLabel(name, { exact: true })
const task = (page, title) => page.locator('.ppt-today-card__body').filter({ hasText: title })
const result = page => page.locator('.ppt-publish-result')
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const fullRoster = () => Array.from({ length: 25 }, (_, index) => studentIdOf(index + 1))

async function prepare(page, { width = 1180, height = 820 } = {}) {
  await page.clock.setFixedTime(new Date('2026-11-28T23:59:59+08:00'))
  await page.setViewportSize({ width, height })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(async () => {
    await window.__pptTest.demoClass.enter()
    window.__pptTest.shell.navigate('work')
  })
  await expect(opener(page)).toBeEnabled()
}

async function fillForm(page, title, date, pages) {
  await opener(page).press('Enter')
  await field(page, '任務名稱').fill(title)
  if (date) await field(page, '截止日').fill(date)
  if (pages) await field(page, '頁碼').fill(pages)
}

test('空白由表單與送出入口共同擋下，不分科全班只發布一次', async ({ page }) => {
  await prepare(page)
  await fillForm(page, '', '2026-11-28', 'p.1')
  await expect(submit(page)).toBeDisabled()
  await field(page, '任務名稱').press('Enter')
  await form(page).evaluate(node => node.requestSubmit())
  expect((await inspect(page)).queue).toEqual([])
  await field(page, '任務名稱').fill('合成全班')
  await expect(field(page, '頁碼')).toHaveValue('p.1')
  await submit(page).click()
  await expect(task(page, '合成全班')).toContainText('待收 25 完成 0/25')
  const { queue } = await inspect(page)
  expect(queue).toHaveLength(1)
  expect(queue[0].payload).toEqual({
    task_id: expect.any(String), title: '合成全班', task_type: '作業', page_text: 'p.1',
    published_on: '2026-11-28', due_on: '2026-11-28', assignee_ids: fullRoster(),
  })
})

for (const [width, height] of [[1180, 820], [820, 820], [390, 844]]) {
  test('用鍵盤走科目與收合列，保留欄位與回焦，寬度 ' + width, async ({ page }, info) => {
    await prepare(page, { width, height })
    await page.evaluate(() => window.__pptTest.plaza.updateStudent(2, { exempt_subjects: ['數學'] }))
    const villager = page.locator('.ppt-plaza-card').first()
    await expect(villager).toBeAttached()
    const sizeOfVillager = () => villager.evaluate(element => {
      const { width, height, left } = element.getBoundingClientRect()
      return { width, height, left }
    })
    const thirdBefore = await sizeOfVillager()
    await fillForm(page, '合成鍵盤', '2026-11-28', 'p.2')
    const first = subject(page, '國語')
    const second = subject(page, '數學')
    const fold = button(form(page), '不用交 1 人')
    // Chromium 會逐一停在日期欄位內的年、月、日與日曆按鈕。
    await field(page, '截止日').focus()
    for (let step = 0; step < 5 && !(await first.evaluate(node => node === document.activeElement)); step++) {
      await page.keyboard.press('Tab')
    }
    await expect(first).toBeFocused()
    await first.press('ArrowRight')
    await expect(second).toBeFocused()
    await expect(second).toHaveAttribute('aria-checked', 'true')
    await expect(second).toHaveClass(/ppt-look-is-selected/)
    await page.keyboard.press('Tab')
    await expect(fold).toBeFocused()
    await fold.press('Enter')
    await expect(fold).toHaveAttribute('aria-expanded', 'true')
    await expect(form(page).getByRole('listitem')).toHaveText('02測試02數學')
    await page.keyboard.press('Shift+Tab')
    await expect(second).toBeFocused()
    await expect(field(page, '頁碼')).toHaveValue('p.2')
    await expect.poll(() => form(page).evaluate(node => [
      document.documentElement.scrollWidth - document.documentElement.clientWidth, node.scrollWidth - node.clientWidth,
    ])).toEqual([0, 0])
    await page.screenshot({ path: info.outputPath('科目-' + width + '.png'), animations: 'disabled' })
    await button(form(page), '取消').click()
    await expect(opener(page)).toBeFocused()
    expect(await sizeOfVillager()).toEqual(thirdBefore)
    await fillForm(page, '合成關閉')
    await second.click()
    await opener(page).click()
    await expect(opener(page)).toBeFocused()
    await fillForm(page, '合成送出', '2026-11-28')
    await expect(second).toHaveAttribute('aria-checked', 'false')
    await second.click()
    await submit(page).press('Enter')
    await expect(opener(page)).toBeFocused()
    await expect(task(page, '合成送出')).toContainText('待收 24 完成 0/24')
    expect((await inspect(page)).queue[0].payload.assignee_ids).toEqual(fullRoster())
    await result(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('發布-' + width + '.png'), animations: 'disabled' })
  })
}
