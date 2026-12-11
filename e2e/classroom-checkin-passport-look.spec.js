import { expect, test } from '@playwright/test'
import { expectCheckinReturn } from './checkin-fixture.js'
import { assignment, openClassroomPassport, openStudentCheckin, startCheckin } from './classroom-fixture.js'
import { button, enter, openCard, passport, tab, taskRow } from './passport-fixture.js'

test.use({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

test('老師點收的小隊色點沿用一般廣場的顏色', async ({ page }) => {
  await startCheckin(page)
  await expect(page.locator('.ppt-checkin-area').first()).toBeVisible()
  const areas = page.locator('.ppt-checkin-area').filter({ has: page.locator('.ppt-plaza-flag') })
  const flags = await areas.evaluateAll(nodes => Object.fromEntries(nodes.map(area => [
    area.querySelector('h3').textContent.trim(),
    getComputedStyle(area.querySelector('.ppt-plaza-flag')).backgroundColor,
  ])))
  expect(Object.keys(flags).length).toBeGreaterThan(0)
  await page.locator('.ppt-checkin').getByRole('button', { name: '離開', exact: true }).click()
  for (const [name, color] of Object.entries(flags)) {
    const squad = page.locator('.ppt-plaza-squad').filter({ has: page.getByRole('heading', { name, exact: true }) })
    const normal = await squad.locator('.ppt-plaza-flag').evaluate(node => getComputedStyle(node).backgroundColor)
    expect.soft(color, name).not.toBe('rgba(0, 0, 0, 0)')
    expect.soft(color, name).toBe(normal)
  }
})

const disabledLook = locator => locator.evaluate(node => {
  const style = getComputedStyle(node)
  return { border: style.border, face: style.backgroundColor, color: style.color, opacity: style.opacity }
})

test('護照停用的儲存及送出按鈕只降低不透明度，小隊欄位維持實線', async ({ page }) => {
  await openClassroomPassport(page)
  const dialog = passport(page)
  await tab(page, '編輯資料').click()
  const save = button(dialog, '儲存變更')
  const group = dialog.getByLabel('所屬小隊')
  await expect(save).toBeDisabled()
  await expect(group).toBeDisabled()
  await expect.soft(group).toHaveCSS('border-top-style', 'solid')
  const disabledSave = await disabledLook(save)
  const name = dialog.getByLabel('村民姓名')
  const originalName = await name.inputValue()
  await name.fill(originalName + '改')
  await expect(save).toBeEnabled()
  expect.soft(disabledSave).toEqual({ ...await disabledLook(save), opacity: '0.45' })
  expect.soft(disabledSave.border).not.toContain('dashed')
  await name.fill(originalName)
  await expect(save).toBeDisabled()

  await tab(page, '存摺與操作').click()
  const send = button(dialog, '送出')
  await expect(send).toBeDisabled()
  const disabledSend = await disabledLook(send)
  await dialog.getByLabel('金額', { exact: true }).fill('1')
  await dialog.getByLabel('原因', { exact: true }).fill('合成測試原因')
  await expect(send).toBeEnabled()
  expect.soft(disabledSend).toEqual({ ...await disabledLook(send), opacity: '0.45' })
  expect.soft(disabledSend.border).not.toContain('dashed')
})

test('護照資產總額用主要文字色，拆分用杏色，兩處都用等寬數字', async ({ page }) => {
  await openClassroomPassport(page)
  const assets = passport(page).locator('.ppt-passport-assets')
  const total = assets.locator('.ppt-passport-assets__total b')
  const breakdown = assets.locator('.ppt-passport-assets__breakdown dd')
  await expect(breakdown).toHaveCount(3)
  await expect.soft(total).toHaveCSS('color', 'rgb(62, 74, 82)')
  await expect.soft(total).toHaveCSS('font-variant-numeric', 'tabular-nums')
  for (const amount of await breakdown.all()) {
    await expect.soft(amount).toHaveCSS('color', 'rgb(166, 95, 18)')
    await expect.soft(amount).toHaveCSS('font-variant-numeric', 'tabular-nums')
  }
})

test('不用交的科目未選時與更換頭像同一外觀，選中時套共用選取樣式', async ({ page }) => {
  await openClassroomPassport(page)
  const dialog = passport(page)
  await tab(page, '編輯資料').click()
  const subject = button(dialog, '國語')
  const avatar = button(dialog, '更換頭像')
  await expect(subject).toBeVisible()
  await page.mouse.move(0, 0)
  const face = locator => locator.evaluate(node => {
    const style = getComputedStyle(node)
    return { border: style.border, face: style.backgroundColor, radius: style.borderRadius, shadow: style.boxShadow }
  })
  const normal = await face(avatar)
  expect(await face(subject)).toEqual(normal)
  await subject.click()
  await page.mouse.move(0, 0)
  await expect(subject).toHaveAttribute('aria-pressed', 'true')
  await expect(subject).toHaveClass(/ppt-look-is-selected/)
  const selected = await face(subject)
  expect(selected.radius).toBe(normal.radius)
  expect(selected.border).not.toBe(normal.border)
  expect(selected.face).not.toBe(normal.face)
  expect(selected.shadow).not.toBe(normal.shadow)
})

test('退出學生點收有四位數提示及分隔線，關閉鈕和 Esc 都會還焦', async ({ page }) => {
  await openStudentCheckin(page, { useEntry: true })
  const exit = button(page.locator('.ppt-student-mode'), '退出')
  await exit.click()
  const dialog = page.getByRole('alertdialog', { name: '退出學生點收', exact: true })
  await expect.soft(dialog.getByLabel('老師密碼（4 位數）', { exact: true })).toBeVisible()
  const actions = dialog.locator('.ppt-entry-form-actions')
  expect.soft(await actions.evaluate(node => getComputedStyle(node).borderTop)).toBe('1px solid rgb(236, 229, 217)')
  await button(dialog, '關閉').click({ timeout: 5000 })
  await expect(dialog).toHaveCount(0)
  await expect(exit).toBeFocused()
  await exit.click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(exit).toBeFocused()
})

test('護照截止日與狀態緊接作業名稱，歷史任務件數用灰色膠囊', async ({ page }) => {
  await enter(page, { effects: [], operations: [] })
  await openCard(page)
  const task = taskRow(page, 'math')
  await expect(task).toBeVisible()
  const title = await task.getByRole('heading').boundingBox()
  const date = await task.getByText('截止 11/15', { exact: true }).boundingBox()
  const status = await task.locator('.ppt-passport-line .ppt-passport-tag').boundingBox()
  expect.soft(date.x - (title.x + title.width)).toBeLessThanOrEqual(16)
  expect.soft(Math.abs(date.y - title.y)).toBeLessThanOrEqual(4)
  expect.soft(status.x - (date.x + date.width)).toBeLessThanOrEqual(16)
  expect.soft(Math.abs(status.y - date.y)).toBeLessThanOrEqual(4)
  const count = passport(page).getByText(/^\d+ 項$/)
  await expect.soft(count).toHaveCSS('background-color', 'rgb(241, 238, 232)')
  await expect.soft(count).toHaveCSS('border-radius', '999px')
})

test('存摺快速操作使用線條箭頭，滑鼠及 Enter 都能展開收合', async ({ page }) => {
  await openClassroomPassport(page)
  await tab(page, '存摺與操作').click()
  const category = passport(page).getByRole('region', { name: '快速操作' }).locator('details').first()
  const summary = category.locator('summary')
  const arrow = summary.locator('svg')
  const counts = summary.getByText(/^（加 \d+、扣 \d+）$/)
  await expect(summary).toBeVisible()
  await expect.soft(summary).not.toContainText(/[▼▶]/)
  expect.soft(await summary.evaluate(node => getComputedStyle(node).listStyleType)).toBe('none')
  await expect.soft(arrow).toHaveAttribute('stroke', 'currentColor', { timeout: 1500 })
  await expect.soft(counts).toHaveCSS('font-weight', '400', { timeout: 1500 })
  await expect.soft(counts).toHaveCSS('color', 'rgb(107, 116, 123)', { timeout: 1500 })
  await expect(category).toHaveJSProperty('open', true)
  await expect.soft(arrow).toHaveCSS('transform', 'matrix(0, 1, -1, 0, 0, 0)', { timeout: 1500 })
  await summary.click()
  await expect(category).toHaveJSProperty('open', false)
  await expect.soft(arrow).toHaveCSS('transform', 'none', { timeout: 1500 })
  await summary.press('Enter')
  await expect(category).toHaveJSProperty('open', true)
  await summary.press('Enter')
  await expect(category).toHaveJSProperty('open', false)
})

test('護照在學狀態與分段同列，分段維持內容寬度', async ({ page }) => {
  await openClassroomPassport(page)
  await tab(page, '編輯資料').click()
  const dialog = passport(page)
  const enrollment = dialog.getByRole('group', { name: '在學狀態', exact: true })
  const label = await enrollment.getByText('在學狀態', { exact: true }).boundingBox()
  const segment = await enrollment.locator('.ppt-look-seg').boundingBox()
  const column = await dialog.locator('.ppt-passport-main').boundingBox()
  expect.soft(Math.abs(segment.y - label.y)).toBeLessThanOrEqual(8)
  expect.soft(segment.x).toBeGreaterThanOrEqual(label.x + label.width)
  expect.soft(segment.width).toBeLessThan(column.width / 2)

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(enrollment.getByRole('radio')).toHaveCount(4)
  const overflow = await enrollment.evaluate(node => node.scrollWidth - node.clientWidth)
  expect(overflow).toBe(0)
})

test('點收結果廣場顯示該輪日期，缺少對象時只顯示日期', async ({ page }) => {
  const taskId = await startCheckin(page, { marked: true })
  const task = page.locator('.ppt-today-card__body').filter({ hasText: assignment })
  await button(page.locator('.ppt-checkin-footer'), '完成點收').click()
  await expectCheckinReturn(page, task)
  await task.click()
  const title = page.locator('.ppt-plaza[data-checkin-round] .ppt-plaza__result-task')
  await expect(title.getByText(assignment, { exact: true })).toBeVisible()
  await expect.soft(title.locator('span')).toHaveText('11/15', { timeout: 3000 })

  await button(page.locator('.ppt-checkin-result'), '關掉').click()
  await expect(title).toHaveCount(0)
  await page.evaluate(data => window.__pptTest.checkinResult.show(data), { taskId, title: assignment, count: 20 })
  await expect(page.locator('[data-checkin-round="checkin-example-round"]')).toBeVisible()
  await expect.soft(title.locator('span')).toHaveText('11/28', { timeout: 3000 })
  await expect.soft(title.locator('span')).toHaveCSS('color', 'rgb(107, 116, 123)', { timeout: 3000 })
})
