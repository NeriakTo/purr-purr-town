import { expect, test } from '@playwright/test'
import { added, diff, member } from './agent-history-classroom-fixture.js'
import { actionRow, agentRows, button, details, enterManagementHistory, expand, managementCases, managementRows, student } from './agent-history-management-fixture.js'
import { pinPrompt, typeTestPin } from './pin-fixture.js'

const defaults = ['國語', '數學', '英語', '社會', '自然']
const recent = ['國語', '數學', '英語']
const editSubjects = change => member('setting.set', [change, added('private', '合成未允許欄位')], { setting: { key: 'subjects' } })
const created = editSubjects(added('subjects', recent))
const batchName = '合成管理批次'
const settings = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
const section = page => settings(page).locator('.ppt-settings__subjects')
const input = page => section(page).getByRole('textbox', { name: '新科目', exact: true })
const correction = card => button(actionRow(card, '改科目'), '前往更正：科目')
const currentRows = archived => managementRows({ archived, extraRows: [
  { entity: 'setting', key: { key: 'subjects' }, rev: 2, value: { value: recent } },
] })

test('展開才顯示科目前後值、預設五科及順序異動，只列科目白名單', async ({ page }) => {
  const { root } = await enterManagementHistory(page, { records: [
    editSubjects(diff('subjects', defaults, recent)),
    editSubjects(diff('subjects', recent, ['數學', '英語', '國語'])),
    created, editSubjects(diff('subjects', recent, recent)),
  ] })
  await expect(root.getByRole('table', { name: '前後值' })).toHaveCount(0)
  const card = await expand(root, batchName)
  const rows = agentRows(card)
  for (const [index, values] of [
    ['科目', '國語、數學、英語、社會、自然', '國語、數學、英語'],
    ['科目', '國語、數學、英語', '數學、英語、國語（順序有改）'],
    ['科目', '國語、數學、英語、社會、自然', '國語、數學、英語'],
  ].entries()) {
    await expect(details(rows.nth(index)).locator('tbody th, tbody td')).toHaveText(values)
  }
  await expect(details(rows.last())).toHaveCount(0)
  await expect(card.getByText('合成未允許欄位', { exact: true })).toHaveCount(0)
})

test('科目更正走 PIN，定位輸入框及修改前，存檔後保留摘要位置', async ({ page }) => {
  const { root, sent } = await enterManagementHistory(page, { records: [...managementCases.slice(0, 9), created], rows: currentRows(), pin: true })
  const card = await expand(root, batchName)
  const trigger = correction(card)
  await trigger.scrollIntoViewIfNeeded()
  const scroller = root.locator('.ppt-agent-history')
  const scroll = await scroller.evaluate(node => node.scrollTop)
  await trigger.click()
  await expect(pinPrompt(page)).toBeVisible()
  await button(pinPrompt(page), '取消').click()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await typeTestPin(page)
  await expect(settings(page).getByRole('tab', { name: '一般設定', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(section(page)).toHaveAttribute('data-history-destination')
  await expect(section(page).locator('.ppt-history-original')).toHaveText('小野修改前：科目 國語、數學、英語、社會、自然')
  await expect(input(page)).toBeFocused()
  await input(page).fill('合成新科目')
  await button(section(page), '新增').click()
  await button(settings(page), '儲存設定').click()
  await expect.poll(() => sent.map(({ type, payload, expect: version }) => ({ type, payload, expect: version }))).toEqual([{
    type: 'setting.set', payload: { key: 'subjects', value: [...recent, '合成新科目'] }, expect: { rev: 2 },
  }])
  await button(settings(page), '回到小野摘要').click()
  await expect(root.getByRole('combobox', { name: '日期' })).toHaveValue('2026-12-07')
  await expect(card.getByRole('button', { name: /^收起/ })).toBeVisible()
  await expect(trigger).toBeFocused()
  await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBe(scroll)
})

test('封存班仍可從摘要定位科目區並查看修改前', async ({ page }) => {
  const { root } = await enterManagementHistory(page, { records: [created], rows: currentRows(true) })
  await correction(await expand(root, batchName)).click()
  await expect(section(page)).toBeFocused()
  await expect(input(page)).toBeDisabled()
  await expect(section(page).locator('.ppt-history-original')).toHaveText('小野修改前：科目 國語、數學、英語、社會、自然')
})

test('學生免交科目可從摘要前往護照第一顆科目', async ({ page }) => {
  const { root } = await enterManagementHistory(page, { records: [member('student.set_exempt_subjects', [
    diff('exempt_subjects', ['國語'], ['數學']),
  ], { student: student(1) })], pin: true })
  const row = actionRow(await expand(root, batchName), '改不用交的科目')
  await expect(details(row).locator('tbody th, tbody td')).toHaveText(['不用交的科目', '國語', '數學'])
  await row.getByRole('button', { name: /^前往更正：/ }).click()
  await typeTestPin(page)
  const passport = page.getByRole('dialog').filter({ has: page.locator('.ppt-passport') })
  await expect(passport.locator('[data-exempt-subject]').first()).toBeFocused()
  await expect(passport.locator('.ppt-history-original')).toHaveText('小野修改前：不用交的科目 國語')
})
