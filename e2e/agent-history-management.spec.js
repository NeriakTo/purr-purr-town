import { expect, test } from '@playwright/test'
import {
  actionRow, agentRows, button, details, dutyPay, enterManagementHistory, expand, managementBatch, managementCases, payroll, student,
} from './agent-history-management-fixture.js'

const expectedActions = [
  ['新增職務', '合成職務甲', '職務 合成職務甲'],
  ['改職務', '合成職務甲', '職務 合成職務甲'],
  ['停用職務', '合成值日生', '職務 合成值日生'],
  ['指派村民', '合成職務甲', '職務 合成職務甲'],
  ['設定值日生', '12/8（二）'],
  ['設定值日生', '12/7（一）'],
  ['新增規則', '合成事件規則 · 遲交扣分', '規則 合成事件規則'],
  ['改規則', '合成規則', '規則 合成規則'],
  ['停用規則', '合成規則', '規則 合成規則'],
  ...['任務類型', '學期區間', '當前學期', '年級和班序', '類別管理', '商店資訊', '貨幣設定', '逾期寬限天數']
    .map(label => ['改' + label, '', label]),
  ['改值日職務'],
]

const expectedValues = [
  [['職務', '尚未建立', '合成職務甲 · 11 積分 · 每週']],
  [['薪資', '9 積分', '11 積分'], ['圖示', '🐾', '沒有圖示']],
  [['狀態', '使用中', '已停用'], ['值日職務', '合成值日生', '未設定']],
  [['指派村民', '5號 測試05、6號 測試06', '未指派']],
  [['值日生', '5號 測試05', '6號 測試06、7號 測試07']],
  [['值日生', '5號 測試05', '6號 測試06、7號 測試07']],
  [['規則', '尚未建立', '合成事件規則（遲交扣分） · -5 積分']],
  [['金額', '+1 積分', '+3 積分']],
  [['狀態', '使用中', '已停用']],
  [['任務類型', '合成甲、合成乙', '合成乙、合成甲（順序有改）']],
  [['期中 起', '12/7（一）', '12/8（二）'], ['學期區間', '—', '其他內容有改']],
  [['學期', '未設定', '115-1']],
  [['年級', '（空白）', '5'], ['班序', '2', '3']],
  [['類別管理', '合成類別', '合成類別（內容有改）']],
  [['商店名稱', '合成商店舊名', '合成商店'], ['商店資訊', '—', '其他內容有改']],
  [['第一層貨幣 1 個等於幾積分', '100', '200']],
  [['逾期寬限天數', '3 天', '1 天']],
  [['值日職務', '合成值日生', '未設定']],
]

test('逐筆揭露對象與指定的更正按鈕，規則動作名不帶點數', async ({ page }) => {
  const { root } = await enterManagementHistory(page, { batches: [
    managementBatch('合成管理批次', managementCases), managementBatch('合成發薪批次', [payroll, dutyPay]),
  ] })
  const card = await expand(root, '合成管理批次')
  await expect(button(card, '撤銷這批')).toHaveCount(0)
  await expect(agentRows(card)).toHaveCount(expectedActions.length)
  for (const [index, [action, subject, correction]] of expectedActions.entries()) {
    const row = agentRows(card).nth(index)
    await expect(row.locator('td').nth(1).locator(':scope > span')).toHaveText(subject ? [action, subject] : [action])
    await expect(row.locator('td').nth(2)).toHaveText('可更正')
    const buttons = row.getByRole('button')
    await expect(buttons).toHaveCount(correction ? 1 : 0)
    if (correction) await expect(button(row, '前往更正：' + correction)).toHaveText('前往更正')
  }
  const pay = await expand(root, '合成發薪批次')
  for (const [index, subject] of ['合成職務甲、合成職務乙等 3 項', '12/8（二）'].entries()) {
    const row = agentRows(pay).nth(index)
    await expect(row.locator('td').nth(1).locator(':scope > span').last()).toHaveText(subject)
    await expect(row.getByRole('button')).toHaveText('撤銷這筆')
  }
})

test('逐筆前後值只呈現展開後有變的允許欄位', async ({ page }) => {
  const noChange = { ...managementCases[1], changes: [] }
  const { root } = await enterManagementHistory(page, { records: [...managementCases, noChange] })
  await expect(root.getByRole('table', { name: '前後值' })).toHaveCount(0)
  const card = await expand(root, '合成管理批次')
  for (const [index, values] of expectedValues.entries()) {
    const table = details(agentRows(card).nth(index)).getByRole('table', { name: '前後值' })
    await expect(table.getByRole('columnheader')).toHaveText(['修改前', '修改後'])
    await expect(table.locator('tbody tr')).toHaveCount(values.length)
    for (const [rowIndex, columns] of values.entries()) {
      await expect(table.locator('tbody tr').nth(rowIndex).locator('th, td')).toHaveText(columns)
    }
  }
  await expect(details(agentRows(card).last())).toHaveCount(0)
  await expect(agentRows(card).last().locator('td').nth(1).locator('span').first()).toHaveText('改職務')
})

test('混合批次撤銷後保留規則的前往更正', async ({ page }) => {
  const points = { type: 'points.adjust', student: student(1), amount: 3, is_new: true,
    committed: true, result: 'committed', can_undo: true, changes: [] }
  const { root } = await enterManagementHistory(page, { records: [points, payroll, managementCases[7]] })
  const card = await expand(root, '合成管理批次')
  await button(card, '撤銷這批').click()
  await expect(agentRows(card).locator('td:nth-child(3)')).toHaveText(['已撤銷', '已撤銷', '可更正'])
  await expect(button(actionRow(card, '改規則'), '前往更正：規則 合成規則')).toHaveText('前往更正')
})
