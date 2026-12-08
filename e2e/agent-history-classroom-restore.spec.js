import { revealWorkFunctions } from './work-menu-fixture.js'
import { expect, test } from '@playwright/test'
import { button } from './agent-history-classroom-fixture.js'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { boardRows, moved, original, originalCustomObjects, originalNoteText, originalObjects, originalSeats, position,
  recovery, restoreAnnouncement, restoreSeating, savedNote } from './agent-history-classroom-restore-fixture.js'

test('原座位與換位名牌跟著格子翻轉，延伸格不可排位', async ({ page }) => {
  const { dialog } = await restoreSeating(page)
  await expect(dialog.getByText('小野修改前：6 位村民換了位置、行數 4、列數 4、學生視角、物件擺放有改、原本沒有座位：4號 測試04')).toBeVisible()
  await expect(moved(dialog)).toHaveCount(4)
  await expect(original(dialog)).toHaveCount(4)
  const shared = position(dialog, '0_1')
  const prior = shared.locator('..').locator('.ppt-seating__original-tag')
  await expect(prior).toHaveText('原：2號')
  await expect(shared).toHaveAccessibleName('第 1 行第 2 列、1號 測試01')
  await expect(shared).toHaveAccessibleDescription('原：2號 測試02')
  const [cellBox, tagBox, currentLabelBox] = await Promise.all([
    shared.boundingBox(), prior.boundingBox(), shared.locator('.ppt-seating__current-move').boundingBox(),
  ])
  expect(tagBox.y).toBeGreaterThan(cellBox.y)
  expect(tagBox.x).toBeGreaterThan(cellBox.x)
  expect(tagBox.y + tagBox.height).toBeLessThanOrEqual(currentLabelBox.y)
  const extension = dialog.locator('.ppt-seating__cell--outside').filter({ hasText: '原：5號 測試05' })
  await expect(extension).toBeVisible()
  await expect(extension.locator('button, [data-seating-position]')).toHaveCount(0)
  const sourceBox = await shared.boundingBox()
  const extensionBox = await extension.boundingBox()
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(extensionBox.x + extensionBox.width / 2, extensionBox.y + extensionBox.height / 2, { steps: 12 })
  await expect(dialog.locator('.ppt-seating__drag')).toHaveText('1號 測試01')
  await page.mouse.up()
  await expect(shared).toHaveAccessibleName('第 1 行第 2 列、1號 測試01')
  await expect(position(dialog, '1_2').locator('..').locator('.ppt-seating__original-seat, .ppt-seating__current-move')).toHaveCount(0)
  await shared.focus()
  await page.keyboard.press('ArrowDown')
  await expect(position(dialog, '1_1')).toBeFocused()
  await position(dialog, '2_2').focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(position(dialog, '2_2')).toBeFocused()
  await button(dialog, '切換為學生視角').click()
  expect((await extension.boundingBox()).y).toBeLessThan((await shared.boundingBox()).y)
  await expect(shared).toHaveAccessibleDescription('原：2號 測試02')
  await shared.focus()
  await page.keyboard.press('ArrowUp')
  await expect(position(dialog, '1_1')).toBeFocused()
  await expect(dialog.locator('[data-seating-position]')).toHaveCount(9)
  await dialog.getByLabel('行數（1 到 12）').fill('4')
  await dialog.getByLabel('行數（1 到 12）').press('Enter')
  await dialog.getByLabel('列數（1 到 12）').fill('4')
  await dialog.getByLabel('列數（1 到 12）').press('Enter')
  await expect(position(dialog, '3_3')).toHaveAccessibleDescription('原：5號 測試05')
  await position(dialog, '0_1').click()
  await position(dialog, '0_0').click()
  await expect(moved(dialog)).toHaveCount(3)
  await expect(original(dialog)).toHaveCount(3)
})

test('座位表第一次存檔沒有修改前標示或排回按鈕', async ({ page }) => {
  const { dialog } = await restoreSeating(page, { first: true })
  await expect(position(dialog, '0_1')).toBeVisible()
  await expect(dialog.getByText(/^小野修改前/)).toHaveCount(0)
  await expect(button(dialog, '排回小野修改前')).toHaveCount(0)
  await expect(original(dialog)).toHaveCount(0)
  await expect(moved(dialog)).toHaveCount(0)
})

async function checkReturned(state) {
  await expect(state.root.getByRole('combobox', { name: '日期' })).toHaveValue('2026-12-07')
  await expect(state.card.getByRole('button', { name: /^收起/ })).toBeVisible()
  await expect(state.trigger).toBeFocused()
  await expect.poll(() => state.scroll.evaluate(node => node.scrollTop)).toBe(state.location)
}

for (const exit of ['回到小野摘要', '關閉']) {
  test(`連鎖排回後按「${exit}」只存一次並回到原摘要`, async ({ page }) => {
    const state = await restoreSeating(page, { withScroll: true })
    const { dialog, sent } = state
    await button(dialog, '排回小野修改前').click()
    await expect(button(dialog, '關閉')).toBeFocused()
    await expect(button(dialog, '排回小野修改前')).toHaveCount(0)
    await expect(dialog.getByText(/^小野修改前/)).toHaveCount(0)
    await expect(original(dialog)).toHaveCount(0)
    await expect(moved(dialog)).toHaveCount(0)
    await expect(dialog.getByLabel('行數（1 到 12）')).toHaveValue('4')
    await expect(dialog.getByLabel('列數（1 到 12）')).toHaveValue('4')
    await expect(button(dialog, '切換為老師視角')).toBeVisible()
    await expect(position(dialog, '3_3')).toHaveAccessibleName(/5號 測試05/)
    await expect(button(dialog, '4號 測試04')).toBeVisible()
    await expect(position(dialog, '2_0')).toHaveAccessibleName(/合成講桌/)
    expect(sent.filter(op => op.type === 'seating.save')).toHaveLength(0)
    await button(dialog, exit).click()
    await checkReturned(state)
    await expect.poll(() => sent.filter(op => op.type === 'seating.save').map(op => op.payload)).toEqual([{
      rows: 4, cols: 4, view: 'student', seats: originalSeats, objects: originalObjects, custom_objects: originalCustomObjects,
    }])
    await button(state.root, '關閉').click()
    await revealWorkFunctions(page)
    await page.locator('[data-ppt-function="seating"]:visible').click()
    await expect(position(dialog, '3_3')).toBeVisible()
    await expect(dialog.getByText(/^小野修改前/)).toHaveCount(0)
    await expect(button(dialog, '回到小野摘要')).toHaveCount(0)
    await expect(button(dialog, '排回小野修改前')).toHaveCount(0)
    await expect(original(dialog)).toHaveCount(0)
    await expect(moved(dialog)).toHaveCount(0)
  })
}

test('原座位有人時連鎖受阻者仍有兩種標示與狀態訊息', async ({ page }) => {
  const { dialog } = await restoreSeating(page, { blocked: true })
  await button(dialog, '排回小野修改前').click()
  await expect(dialog.locator('.ppt-seating__original').getByRole('status'))
    .toHaveText('3 位村民沒排回，原位置已有人或物件：1號 測試01、2號 測試02、3號 測試03')
  await expect(position(dialog, '0_0')).toHaveAccessibleName(/7號 測試07/)
  await expect(position(dialog, '0_0')).toHaveAccessibleDescription('原：1號 測試01')
  await expect(original(dialog)).toHaveCount(3)
  await expect(moved(dialog)).toHaveCount(3)
  await expect(button(dialog, '排回小野修改前')).toHaveCount(0)
})

test('封存中的班能看原座位，排回鈕停用', async ({ page }) => {
  const { dialog } = await restoreSeating(page, { archived: true })
  await expect(dialog.getByText('這個班已封存，不能再記')).toBeVisible()
  await expect(button(dialog, '排回小野修改前')).toBeDisabled()
  await expect(original(dialog)).toHaveCount(4)
})

test('排回後發生版本衝突，重新載入可按新版排法再次排回', async ({ page }) => {
  const { dialog } = await restoreSeating(page)
  await button(dialog, '排回小野修改前').click()
  await page.evaluate(({ scope, seats }) => window.__pptTest.board.loadConfirmed({ scope, rows: [{
    entity: 'seating', key: { class_id: scope.classId }, rev: 2,
    value: { rows: 4, cols: 4, view: 'teacher',
      seats: { '0_0': seats['0_0'], '0_1': seats['0_1'], '1_2': seats['1_2'], '2_1': seats['0_2'] },
      objects: {}, custom_objects: [] },
  }] }), { scope: DEMO_SCOPE, seats: originalSeats })
  await button(dialog, '關閉').click()
  const conflict = page.getByRole('alertdialog', { name: '座位表剛被另一台裝置改過' })
  await button(conflict, '重新載入').click()
  await expect(button(dialog, '排回小野修改前')).toBeEnabled()
  await expect(position(dialog, '2_1')).toHaveAccessibleName(/3號 測試03/)
  await expect(position(dialog, '0_2')).toHaveAccessibleDescription('原：3號 測試03')
  await expect(original(dialog)).toHaveCount(2)
})

test('移除的公告保留原文、原色與原角度，貼回原排序並回摘要', async ({ page }) => {
  const state = await restoreAnnouncement(page, { withScroll: true })
  const { dialog, sent } = state
  const row = recovery(dialog)
  const reattach = button(row, '重新貼回')
  await expect(row.getByText('小野移除的公告', { exact: true })).toBeVisible()
  await expect(row).toHaveAttribute('data-history-destination', 'true')
  await expect(row.locator('[data-board-color]')).toHaveText(savedNote.text, { useInnerText: true })
  expect(await row.locator('[data-board-color]').textContent()).toBe(savedNote.text)
  await expect(row.locator('[data-board-color]')).toHaveCSS('white-space', 'pre-wrap')
  await expect(row.locator('[data-board-color]')).toHaveAttribute('data-board-color', '0')
  await expect(reattach).toBeFocused()
  await reattach.click()
  await expect.poll(() => sent.filter(op => op.type === 'announcement.save')).toMatchObject([{
    payload: { announcement_id: savedNote.id, text: savedNote.text, color: savedNote.color, rotation: 12.5 },
    expect: { rev: savedNote.rev },
  }])
  await expect(row).toHaveCount(0)
  const notes = boardRows(dialog)
  await expect(notes).toHaveCount(3)
  await expect(notes.nth(0).getByRole('textbox')).toHaveValue('合成先貼的公告')
  await expect(notes.nth(1).getByRole('textbox')).toHaveValue(savedNote.text)
  await expect(notes.nth(2).getByRole('textbox')).toHaveValue('合成後貼的公告')
  await expect(notes.nth(1)).toHaveAttribute('data-history-destination', 'true')
  await expect(notes.nth(1).getByRole('textbox', { name: '公告內容' })).toBeFocused()
  await expect(dialog.getByText(/小野修改前/)).toHaveCount(0)
  await button(dialog, '回到小野摘要').click()
  await checkReturned(state)
})

test('從改公告找回時，能看見原底色且貼回後列出小野修改前全文', async ({ page }) => {
  const { dialog } = await restoreAnnouncement(page, { edit: true, color: '#DFF5E1' })
  const row = recovery(dialog)
  await expect(row.getByText('已移除的公告', { exact: true })).toBeVisible()
  await expect(row.locator('[data-board-color]')).toHaveAttribute('data-board-color', '3')
  await expect(row.locator('[data-board-color]')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await button(row, '重新貼回').click()
  const note = boardRows(dialog).and(dialog.locator('[data-history-destination]'))
  await expect(note).toHaveAttribute('data-history-destination', 'true')
  await expect(note.getByText(/小野修改前/)).toContainText(originalNoteText.replace('\n', ' '))
  await expect(note.getByRole('textbox', { name: '公告內容' })).toBeFocused()
})

test('重新貼回被拒時只在找回列提示，按鈕仍可再送', async ({ page }) => {
  const { dialog, sent } = await restoreAnnouncement(page, { rejectAnnouncementSaves: 1 })
  const row = recovery(dialog)
  await expect(row).toBeVisible()
  await button(row, '重新貼回').click()
  await expect(row.getByRole('alert')).toHaveText('公告沒有存')
  await expect(dialog.locator('.ppt-board-editor__add').getByRole('alert')).toHaveCount(0)
  await expect(boardRows(dialog)).toHaveCount(2)
  await expect(button(row, '重新貼回')).toBeEnabled()
  await button(row, '重新貼回').click()
  await expect(row).toHaveCount(0)
  await expect(boardRows(dialog)).toHaveCount(3)
  await expect.poll(() => sent.filter(op => op.type === 'announcement.save').length).toBe(2)
})

test('別處已貼回時直接定位原公告，從齒輪開也沒有找回列', async ({ page }) => {
  const { dialog, root } = await restoreAnnouncement(page, { alreadyRestored: true })
  const destination = boardRows(dialog).and(dialog.locator('[data-history-destination]'))
  await expect(destination.getByRole('textbox', { name: '公告內容' })).toBeFocused()
  await expect(destination.getByRole('textbox')).toHaveValue(savedNote.text)
  await expect(recovery(dialog)).toHaveCount(0)
  await expect(dialog.getByText(/小野修改前/)).toHaveCount(0)
  await button(dialog, '回到小野摘要').click()
  await button(root, '關閉').click()
  await button(page, '編輯村莊布告欄').click()
  await expect(boardRows(dialog)).toHaveCount(3)
  await expect(recovery(dialog)).toHaveCount(0)
  await expect(button(dialog, '回到小野摘要')).toHaveCount(0)
})

test('封存的布告欄可讀移除原文，重新貼回停用且焦點停在找回列', async ({ page }) => {
  const { dialog } = await restoreAnnouncement(page, { archived: true })
  const row = recovery(dialog)
  await expect(row).toBeFocused()
  await expect(row.locator('[data-board-color]')).toHaveText(savedNote.text)
  await expect(button(row, '重新貼回')).toBeDisabled()
})
