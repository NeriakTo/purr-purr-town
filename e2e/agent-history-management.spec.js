import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import {
  actionRow, agentRows, button, details, dutyPay, enterManagementHistory, expand, managementBatch, managementCases,
  noPayroll, payroll, student,
} from './agent-history-management-fixture.js'

const expectedActions = [
  ['新增職務', '合成職務甲', '職務 合成職務甲'],
  ['改職務', '合成職務甲', '職務 合成職務甲'],
  ['停用職務', '合成值日生', '職務 合成值日生'],
  ['指派村民', '合成職務甲', '職務 合成職務甲'],
  ['設定值日生', '12/8（二）', '今日值日生'],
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

test('薪資依職務期別與金額分組並顯示跳過人次和值日人數', async ({ page }) => {
  const { root } = await enterManagementHistory(page, { records: [payroll, noPayroll, dutyPay] })
  const card = await expand(root, '合成管理批次')
  const expected = [
    ['這次發給 3 人，共 +35 積分', '合成職務甲 · 12/7～12/13 · 每人 +11：1號 測試01、2號 測試02',
      '合成職務乙 · 一次性 · 每人 +13：3號 測試03', '這次不發的', '已發過：1 人次',
      '跨切換日：1 項職務', '值日職務：從布告欄發'],
    ['這次沒有發放', '這次不發的', '已發過：3 人次'],
    ['這次發給 2 人，共 +100 積分', '12/8（二） · 每人 +50：5號 測試05、6號 測試06', '2 人已領過', '1 人待確認'],
  ]
  for (const [index, lines] of expected.entries()) {
    await expect(details(agentRows(card).nth(index)).locator('p, h4')).toHaveText(lines)
  }
  await expect(root).not.toContainText(/2026-W50|\bonce\b|skipped_counts|student_id/)
})

test('薪資期別顯示日期、月份、學期並略過不認得的代號', async ({ page }) => {
  const periods = ['2026-12-11', '2026-12', '115-1', '2026-W99', '合成未知期別']
  const record = { ...payroll, students: [student(1)], skipped_counts: {}, paid: periods.map(period =>
    ({ student: student(1), job: payroll.jobs[0], amount: 11, period })) }
  const { root } = await enterManagementHistory(page, { records: [record] })
  const card = await expand(root, '合成管理批次')
  await expect(details(agentRows(card).first()).locator('p')).toHaveText([
    '這次發給 1 人，共 +55 積分',
    ...['12/11（五）', '2026 年 12 月', '115-1', '', ''].map(period => ['合成職務甲', period, '每人 +11：1號 測試01']
      .filter(Boolean).join(' · ')),
  ])
})

test('展開薪資後的單筆撤銷保留收據目標並送出原操作編號', async ({ page }) => {
  const { root, sent } = await enterManagementHistory(page, { records: [payroll] })
  const card = await expand(root, '合成管理批次')
  const { apiOrigin } = readE2eSettings(process.env)
  let targets
  await page.route(apiOrigin + '/api/v2/ops', async route => {
    const [{ op_id: opId }] = route.request().postDataJSON().ops
    targets = await page.evaluate(async opId => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('ppt-revamp')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction('queuedTargets').objectStore('queuedTargets').index('byOperation').getAll(opId)
          request.onsuccess = () => resolve(request.result.map(({ entity, entityKey }) => [entity, entityKey]))
          request.onerror = () => reject(request.error)
        })
      } finally {
        db.close()
      }
    }, opId)
    await route.fallback()
  })
  await button(agentRows(card).first(), '撤銷這筆').click()
  await expect.poll(() => sent.map(({ type, payload }) => [type, payload])).toEqual([
    ['op.undo', { target_op_id: '合成管理批次0' }],
  ])
  expect(targets).toEqual([['account', JSON.stringify({ student_id: student(1).id })]])
})
