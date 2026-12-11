import { revealWorkFunctions } from './work-menu-fixture.js'
import { expect, test } from '@playwright/test'
import { typeTestPin, pinPrompt } from './pin-fixture.js'
import {
  actionRow, announcement, batch, button, cases, diff, enterClassroomHistory, expand, history, member,
  openClassroomHistory, originalAnnouncement, privateRule, student,
} from './agent-history-classroom-fixture.js'

const destination = (page, name) => page.getByRole('dialog', { name, exact: true })
const correction = (card, action) => actionRow(card, action).getByRole('button', { name: /^前往更正/ })
const returnButton = dialog => button(dialog, '回到小野摘要')
const scrollOf = root => root.locator('.ppt-agent-history')
async function openAndRemember(root, card, action) {
  const trigger = correction(card, action)
  await trigger.scrollIntoViewIfNeeded()
  const scroll = await scrollOf(root).evaluate(node => node.scrollTop)
  await trigger.click()
  return { trigger, scroll }
}

async function returnAndCheck(root, card, dialog, { trigger, scroll }) {
  await returnButton(dialog).click()
  await expect(root.getByRole('combobox', { name: '日期' })).toHaveValue('2026-12-07')
  await expect(card.getByRole('button', { name: /^收起/ })).toBeVisible()
  await expect(trigger).toBeFocused()
  await expect.poll(() => scrollOf(root).evaluate(node => node.scrollTop)).toBe(scroll)
}

test('基本資訊先過 PIN 並聚焦變動欄位，能按原值更正', async ({ page }) => {
  const { sent } = await enterClassroomHistory(page, { pin: true })
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成課堂批次')
  const trigger = correction(card, '改村莊基本資訊')
  await trigger.click()
  await expect(pinPrompt(page)).toBeVisible()
  await button(pinPrompt(page), '取消').click()
  await expect(trigger).toBeFocused()
  const state = await openAndRemember(root, card, '改村莊基本資訊')
  await typeTestPin(page)
  const settings = destination(page, '村莊設定')
  await expect(settings.getByRole('tab', { name: '一般設定' })).toHaveAttribute('aria-selected', 'true')
  const alias = settings.getByLabel('村莊別名（選填）')
  await expect(alias).toBeFocused()
  await expect(settings.locator('[data-history-destination]').getByText(
    '小野修改前：村莊別名 合成原別名、學年度 114、村長姓名 合成原村長', { exact: true },
  )).toBeVisible()
  await alias.fill('合成原別名')
  await settings.getByLabel('村長姓名').fill('合成原村長')
  await button(settings, '儲存設定').click()
  await expect.poll(() => sent.find(op => op.type === 'class.update_info')?.payload).toMatchObject({
    alias: '合成原別名', teacher_name: '合成原村長',
  })
  await returnAndCheck(root, card, settings, state)
})

test('地圖上的小野摘要也能定位村莊基本資訊', async ({ page }) => {
  await enterClassroomHistory(page, { section: 'map' })
  const root = await openClassroomHistory(page, 'map')
  const card = await expand(root, '合成課堂批次')
  const state = await openAndRemember(root, card, '改村莊基本資訊')
  const settings = destination(page, '村莊設定')
  await expect(settings.getByLabel('村莊別名（選填）')).toBeFocused()
  await returnAndCheck(root, card, settings, state)
})

test('護照四種落點聚焦指定欄位，免交規則過 PIN 才顯示', async ({ page }) => {
  const { sent } = await enterClassroomHistory(page, { pin: true })
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成課堂批次')
  const passport = destination(page, '5號 測試05')
  const trigger = correction(card, '改自動免交規則')
  await trigger.click()
  await expect(pinPrompt(page).getByText('編輯資料', { exact: false })).toBeVisible()
  await expect(passport).toHaveCount(0)
  await button(pinPrompt(page), '取消').click()
  await expect(trigger).toBeFocused()
  await expect(root).not.toContainText(privateRule.keyword)
  await expect(root).not.toContainText(privateRule.taskType)
  const rules = await openAndRemember(root, card, '改自動免交規則')
  await typeTestPin(page)
  await expect(passport.locator('[data-exempt-subject]').first()).toBeFocused()
  await expect(passport.getByText('小野修改前：自動免交規則 合成私密關鍵字（合成私密類型）')).toBeVisible()
  await returnAndCheck(root, card, passport, rules)
  for (const [action, label, original] of [
    ['新增村民', '村民姓名', null],
    ['改村民資料', '村民姓名', '小野修改前：村民姓名 測試04、座號 8 號、頭像 沒有頭像'],
    ['改在學狀態', '封存', '小野修改前：在學狀態 在校'],
  ]) {
    const state = await openAndRemember(root, card, action)
    await expect(passport.getByRole('tab', { name: '編輯資料' })).toHaveAttribute('aria-selected', 'true')
    await expect(passport.getByLabel(label, { exact: true })).toBeFocused()
    if (original) await expect(passport.getByText(original, { exact: true })).toBeVisible()
    else await expect(passport.getByText(/小野修改前/)).toHaveCount(0)
    if (action === '改在學狀態') {
      await passport.getByRole('radio', { name: '在校' }).check()
      await button(passport, '儲存變更').click()
      await expect.poll(() => sent.find(op => op.type === 'student.set_enrollment')?.payload.enrollment_status).toBe('enrolled')
    }
    await returnAndCheck(root, card, passport, state)
  }
})

test('小隊定位清單與欄位，保存更正並回摘要', async ({ page }) => {
  const leader = member('group.save', [diff('leader', student(2), null)], { group: { key: 'A', name: '合成小隊' } })
  const { sent } = await enterClassroomHistory(page, { batches: [
    batch('合成課堂批次', cases), batch('合成組長', [leader]),
  ] })
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成課堂批次')
  const squad = destination(page, '小隊管理')
  const created = await openAndRemember(root, card, '新增小隊')
  await expect(squad.getByLabel('小隊名稱')).toBeFocused()
  await expect(squad.getByText(/小野修改前/)).toHaveCount(0)
  await returnAndCheck(root, card, squad, created)
  const edit = await openAndRemember(root, card, '改小隊名稱與組長')
  const name = squad.getByLabel('小隊名稱')
  await expect(name).toBeFocused()
  await expect(squad.getByText('小野修改前：小隊名稱 合成小隊舊名、組長 2號 測試02')).toBeVisible()
  await name.fill('合成小隊舊名')
  await button(squad, '儲存變更').click()
  await expect.poll(() => sent.find(op => op.type === 'group.save')?.payload.name).toBe('合成小隊舊名')
  await returnAndCheck(root, card, squad, edit)
  const assignment = await openAndRemember(root, card, '小隊分配')
  await expect(squad.locator('button[data-history-destination]')).toHaveCount(2)
  await expect(squad.locator('button[data-history-destination]').first()).toBeFocused()
  await expect(squad.locator('section[data-history-destination]')).toContainText('待分配村民')
  await expect(squad.getByText('小野修改前：1號 測試01 在 合成小隊、2號 測試02 待分配')).toBeVisible()
  await returnAndCheck(root, card, squad, assignment)
  const leaderCard = await expand(root, '合成組長')
  const leaderState = await openAndRemember(root, leaderCard, '改小隊名稱與組長')
  await expect(squad.getByLabel('組長')).toBeFocused()
  await returnAndCheck(root, leaderCard, squad, leaderState)
})

test('公告定位原文、可更正後儲存，移除公告開到找回列', async ({ page }) => {
  const { sent } = await enterClassroomHistory(page)
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成課堂批次')
  const board = destination(page, '村莊布告欄')
  const edit = await openAndRemember(root, card, '改公告')
  const row = board.locator('[data-board-row="' + announcement.id + '"][data-history-destination]')
  const text = row.getByRole('textbox', { name: '公告內容' })
  await expect(text).toBeFocused()
  await expect(row.getByText(/小野修改前/)).toContainText(originalAnnouncement.replace('\n', ' '))
  await text.fill(originalAnnouncement)
  await button(row, '儲存').click()
  await expect.poll(() => sent.find(op => op.type === 'announcement.save')?.payload.text).toBe(originalAnnouncement)
  await returnAndCheck(root, card, board, edit)
  const created = await openAndRemember(root, card, '新增公告')
  await expect(text).toBeFocused()
  await expect(board.getByText(/小野修改前/)).toHaveCount(0)
  await returnAndCheck(root, card, board, created)
  const removal = await openAndRemember(root, card, '移除公告')
  await expect(board.locator('[data-history-destination]')).toHaveCount(1)
  await expect(board.locator('[data-history-destination]').getByText('小野移除的公告', { exact: true })).toBeVisible()
  await expect(board.locator('[data-board-row][data-history-destination]')).toHaveCount(0)
  await expect(board.getByText(/小野修改前/)).toHaveCount(0)
  await returnAndCheck(root, card, board, removal)
  await correction(card, '改公告').click()
  await expect(board).toBeVisible()
  await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
  await expect(board).toHaveCount(0)
})

test('座位表回摘要走既有存檔，平常入口沒有摘要按鈕', async ({ page }) => {
  const { sent } = await enterClassroomHistory(page)
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成課堂批次')
  const state = await openAndRemember(root, card, '調整座位表')
  const seating = destination(page, '座位表')
  await expect(seating.getByLabel('行數（1 到 12）')).toBeVisible()
  await button(seating, '切換為學生視角').click()
  await returnAndCheck(root, card, seating, state)
  await expect.poll(() => sent.filter(op => op.type === 'seating.save')).toHaveLength(1)
  await button(history(page), '關閉').click()
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="seating"]:visible').click()
  await expect(seating).toBeVisible()
  await expect(returnButton(seating)).toHaveCount(0)
})

test('缺少村民、全數不支援的小隊與缺少公告顯示錯誤', async ({ page }) => {
  const unsupported = { key: 'G', name: '合成遠隊' }
  const valid = { key: 'A', name: '合成小隊' }
  const missing = { ...announcement, id: '01000000-0000-4000-8000-000000000003' }
  await enterClassroomHistory(page, { batches: [batch('合成缺少資料', [
    member('student.update_profile', [diff('name', '測試04', '測試05')], { student: { ...student(5), id: '合成遺失村民' } }),
    member('group.assign_students', [{ ...diff('group', unsupported, null), student: student(1) }], { students: [student(1)] }),
    member('announcement.save', [diff('text', '合成原公告', missing.text)], { announcement: missing }),
  ]), batch('合成部分支援', [
    member('group.assign_students', [{ ...diff('group', unsupported, valid), student: student(1) }], { students: [student(1)] }),
  ])] })
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成缺少資料')
  for (const [action, problem] of [
    ['改村民資料', '暫時找不到這位村民。'], ['小隊分配', '暫時找不到這個小隊。'], ['改公告', '暫時找不到這則公告。'],
  ]) {
    await correction(card, action).click()
    await expect(root.getByRole('alert')).toHaveText(problem)
  }
  const partial = await expand(root, '合成部分支援')
  await correction(partial, '小隊分配').click()
  const squad = destination(page, '小隊管理')
  await expect(squad.locator('button[data-history-destination]')).toHaveCount(1)
  await expect(squad.getByText('小野修改前：1號 測試01 在 合成遠隊')).toBeVisible()
})
