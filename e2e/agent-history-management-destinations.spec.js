import { expect, test } from '@playwright/test'
import { diff, member } from './agent-history-classroom-fixture.js'
import {
  actionRow, button, dutyJob, editedJob, editedRule, enterManagementHistory, event, expand, firstJob, late,
  managementCases, managementRows, manual, oldLate, retiredRule, ruleRow, settingMember, settingsValues,
} from './agent-history-management-fixture.js'
import { pinPrompt, typeTestPin } from './pin-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const settings = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
const correction = (card, action) => actionRow(card, action).getByRole('button', { name: /^前往更正：/ })
const destination = dialog => dialog.locator('[data-history-destination]')
const original = dialog => destination(dialog).locator('.ppt-history-original')
const save = dialog => button(dialog, '儲存設定').click()
const oldJob = { job_id: dutyJob.id, title: dutyJob.title, salary: 11, cycle: 'weekly', category: 'other' }
const newCategoryId = '10000000-0000-4000-8000-000000000019'

async function open(root, card, action) {
  const trigger = correction(card, action)
  await trigger.scrollIntoViewIfNeeded()
  const scroll = await root.locator('.ppt-agent-history').evaluate(node => node.scrollTop)
  await trigger.click()
  return { trigger, scroll }
}

async function back(root, card, dialog, { trigger, scroll }) {
  await button(dialog, '回到小野摘要').click()
  await expect(root.getByRole('combobox', { name: '日期' })).toHaveValue('2026-12-07')
  await expect(card.getByRole('button', { name: /^收起/ })).toBeVisible()
  await expect(trigger).toBeFocused()
  await expect.poll(() => root.locator('.ppt-agent-history').evaluate(node => node.scrollTop)).toBe(scroll)
}

async function tab(dialog, name) {
  await expect(dialog.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
}

test('職務四種落點遵循 PIN、顯示停用與焦點，值日職務能恢復使用', async ({ page }) => {
  const { root, sent } = await enterManagementHistory(page, { records: managementCases, pin: true })
  const card = await expand(root, '合成管理批次')
  const dialog = settings(page)
  const trigger = correction(card, '新增職務')
  await trigger.click()
  await expect(pinPrompt(page)).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await button(pinPrompt(page), '取消').click()
  await expect(trigger).toBeFocused()
  for (const [action, id, label, prior] of [
    ['新增職務', firstJob.id, '職稱', null],
    ['改職務', firstJob.id, '薪資', '小野修改前：薪資 9 積分、圖示 🐾'],
    ['停用職務', dutyJob.id, '重新啟用', '小野修改前：狀態 使用中、值日職務 合成值日生'],
    ['指派村民', firstJob.id, '未指派', '小野修改前：指派村民 5號 測試05、6號 測試06'],
  ]) {
    const state = await open(root, card, action)
    if (action === '新增職務') await typeTestPin(page)
    await tab(dialog, '職務設定')
    const row = destination(dialog)
    await expect(row).toHaveAttribute('data-job-id', id)
    const focus = label === '重新啟用' || label === '未指派' ? button(row, label) : row.getByLabel(label, { exact: true })
    await expect(focus).toBeFocused()
    if (prior) await expect(original(dialog)).toHaveText(prior)
    else await expect(original(dialog)).toHaveCount(0)
    if (id === dutyJob.id) {
      await expect(dialog.getByRole('checkbox', { name: '顯示已停用 1', exact: true })).toBeChecked()
      await focus.click()
      await expect(button(row, '停用')).toBeVisible()
      await save(dialog)
      await expect.poll(() => sent.map(({ type, payload }) => [type, payload])).toEqual([['job.save', oldJob]])
    }
    await back(root, card, dialog, state)
  }
})

test('手動規則金額能儲存並保留回程，只有圖示有變時聚焦列', async ({ page }) => {
  const iconEdit = member('rule.save', [diff('icon', '🐾', null)], { rule: manual, amount: 3 })
  const { root, sent } = await enterManagementHistory(page, { records: [editedRule, iconEdit] })
  const card = await expand(root, '合成管理批次')
  const dialog = settings(page)
  const triggers = card.getByRole('button', { name: '前往更正：規則 合成規則', exact: true })
  await triggers.first().click()
  await tab(dialog, '行為規範')
  await expect(destination(dialog)).toHaveAttribute('data-rule-id', manual.id)
  const amount = destination(dialog).getByLabel('金額', { exact: true })
  await expect(amount).toBeFocused()
  await expect(original(dialog)).toHaveText('小野修改前：金額 +1 積分')
  await amount.fill('1')
  await save(dialog)
  await expect.poll(() => sent.map(({ type, payload }) => [type, payload])).toEqual([['rule.save', {
    rule_id: manual.id, name: manual.name, amount: 1, kind: 'manual',
  }]])
  await button(dialog, '回到小野摘要').click()
  await expect(triggers.first()).toBeFocused()
  await triggers.last().click()
  await expect(destination(dialog)).toBeFocused()
  await expect(original(dialog)).toHaveText('小野修改前：圖示 🐾')
})

test('停用的手動規則自動顯示並聚焦重新啟用', async ({ page }) => {
  const rows = managementRows({ extraRows: [ruleRow(manual, { kind: 'manual', amount: 3, disabled: true })] })
  const { root } = await enterManagementHistory(page, { rows, records: [retiredRule(manual)] })
  const card = await expand(root, '合成管理批次')
  const state = await open(root, card, '停用規則')
  const dialog = settings(page)
  await tab(dialog, '行為規範')
  await expect(dialog.getByRole('checkbox', { name: '顯示已停用', exact: true })).toBeChecked()
  await expect(destination(dialog)).toHaveAttribute('data-rule-id', manual.id)
  await expect(button(destination(dialog), '重新啟用')).toBeFocused()
  await expect(original(dialog)).toHaveText('小野修改前：狀態 使用中')
  await back(root, card, dialog, state)
})

test('事件規則金額聚焦後可存並返回，保留網站無法輸入欄位的原值', async ({ page }) => {
  const edited = member('rule.save', [
    diff('name', '合成舊名稱', late.name), diff('amount', -3, -5), diff('category', '合成類別', null), diff('icon', '🐾', null),
  ], { rule: late, amount: -5 })
  const { root, sent } = await enterManagementHistory(page, { records: [edited], section: 'map' })
  const card = await expand(root, '合成管理批次')
  const state = await open(root, card, '改規則')
  const dialog = settings(page)
  await tab(dialog, '自動化設定')
  await expect(destination(dialog)).toHaveAttribute('data-rule-event', event)
  const amount = destination(dialog).getByLabel('遲交扣分金額', { exact: true })
  await expect(amount).toBeFocused()
  await expect(original(dialog)).toHaveText('小野修改前：規則名稱 合成舊名稱、金額 -3 積分、分類 合成類別、圖示 🐾')
  await amount.fill('-3')
  await save(dialog)
  await expect.poll(() => sent.map(({ type, payload }) => [type, payload])).toEqual([['rule.save', {
    rule_id: late.id, name: late.name, amount: -3, kind: 'event', event,
  }]])
  await back(root, card, dialog, state)
})

test('停用事件規則預選指定版本，重新啟用只送該條', async ({ page }) => {
  const rows = managementRows({ extraRows: [ruleRow(late, { kind: 'event', event, amount: -5, disabled: true })] })
  const { root, sent } = await enterManagementHistory(page, { rows, records: [retiredRule(oldLate)] })
  const card = await expand(root, '合成管理批次')
  const state = await open(root, card, '停用規則')
  const dialog = settings(page)
  await tab(dialog, '自動化設定')
  await expect(destination(dialog)).toHaveAttribute('data-rule-event', event)
  const picker = destination(dialog).getByRole('combobox', { name: '選擇要重新啟用的規則', exact: true })
  await expect(picker).toHaveValue(oldLate.id)
  await expect(picker).toBeFocused()
  await expect(original(dialog)).toHaveText('小野修改前：狀態 使用中')
  await button(destination(dialog), '重新啟用').click()
  await save(dialog)
  await expect.poll(() => sent.map(({ type, payload }) => [type, payload])).toEqual([['rule.save', {
    rule_id: oldLate.id, name: oldLate.name, amount: -3, kind: 'event', event,
  }]])
  await back(root, card, dialog, state)
})

test('本機沒有目標時就在摘要回報職務與規則找不到', async ({ page }) => {
  const rows = managementRows().filter(row => row.key.job_id !== firstJob.id && row.key.rule_id !== manual.id)
  const { root } = await enterManagementHistory(page, { rows, records: [editedJob, editedRule] })
  const card = await expand(root, '合成管理批次')
  for (const [action, message] of [['改職務', '暫時找不到這個職務。'], ['改規則', '暫時找不到這條規則。']]) {
    await correction(card, action).click()
    await expect(root.getByRole('alert')).toHaveText(message)
    await expect(settings(page)).toHaveCount(0)
  }
})

const [, periods] = settingsValues.semesterPeriods
const [, funds] = settingsValues.currency
for (const [key, action, panel, heading, label, previous, input, next] of [
  ['taskTypes', '改任務類型', '一般設定', '任務類型', '新任務類型', '任務類型 合成甲、合成乙',
    '合成新增', ['合成乙', '合成甲', '合成新增']],
  ['semesterPeriods', '改學期區間', '一般設定', '學期區間', '期中 起', '期中 起 12/7（一）',
    '2026-12-07', { ...periods, midterm: { ...periods.midterm, start: '2026-12-07' } }],
  ['schoolCommentClass', '改年級和班序', '一般設定', '村莊基本資訊', '年級', '年級 （空白）、班序 2', '3', { grade: 3, classNum: 3 }],
  ['ruleCategories', '改類別管理', '行為規範', '類別管理', '＋ 新增類別', '類別管理 合成類別',
    '合成新增類別', [{ name: '合成類別', icon: '🍀' }, { name: '合成新增類別', id: newCategoryId }]],
  ['shopMeta', '改商店資訊', '商店設定', '商店資訊', '商店名稱', '商店名稱 合成商店舊名', '合成商店舊名', { name: '合成商店舊名', icon: '🐾' }],
  ['currency', '改貨幣設定', '貨幣設定', '第一層貨幣', '1 個等於幾積分', '第一層貨幣 1 個等於幾積分 100',
    '100', { base: { ...funds.base, icon: '💎' }, tier1: { ...funds.tier1, rate: 100, icon: '🐟' }, tier2: { ...funds.tier2, icon: '🍪' } }],
  ['correctionOverdueGraceDays', '改逾期寬限天數', '自動化設定', '訂正逾期', '逾期寬限天數', '逾期寬限天數 3 天', '3', 3],
  ['currentSemester', '改當前學期', '評語設定', '當前學期', '學期', '學期 未設定', '115-2', '115-2'],
]) {
  test(action + '落在指定區塊並能儲存、回到摘要', async ({ page }) => {
    const { root, sent } = await enterManagementHistory(page, { records: [...managementCases.slice(0, 9), settingMember(key)] })
    const card = await expand(root, '合成管理批次')
    const state = await open(root, card, action)
    const dialog = settings(page)
    await tab(dialog, panel)
    const section = destination(dialog)
    await expect(section.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    await expect(original(dialog)).toHaveText('小野修改前：' + previous + (
      ['semesterPeriods', 'shopMeta'].includes(key) ? '、' + heading + ' —' : ''))
    const control = key === 'ruleCategories' ? button(section, label) : section.getByLabel(label, { exact: true })
    await expect(control).toBeFocused()
    if (key === 'ruleCategories') {
      await control.click()
      const editor = page.getByRole('dialog', { name: label, exact: true })
      await editor.getByLabel('類別名稱', { exact: true }).fill(input)
      await page.evaluate(id => {
        const randomUUID = crypto.randomUUID
        crypto.randomUUID = () => {
          crypto.randomUUID = randomUUID
          return id
        }
      }, newCategoryId)
      await button(editor, '確定').click()
    } else {
      await control.fill(input)
      if (key === 'taskTypes') await button(section, '新增').click()
    }
    await save(dialog)
    await expect.poll(() => sent.map(({ type, payload }) => [type, payload])).toEqual([['setting.set', { key, value: next }]])
    await back(root, card, dialog, state)
  })
}

test('封存班級仍可看原值並聚焦外框，選單開啟保持一般設定', async ({ page }) => {
  const { root } = await enterManagementHistory(page, { rows: managementRows({ archived: true }), records: [editedJob] })
  const card = await expand(root, '合成管理批次')
  const state = await open(root, card, '改職務')
  const dialog = settings(page)
  await expect(dialog.getByRole('alert')).toHaveText('這個班已封存，不能再記')
  await expect(destination(dialog)).toBeFocused()
  await expect(original(dialog)).toHaveText('小野修改前：薪資 9 積分、圖示 🐾')
  await back(root, card, dialog, state)
  await button(root, '關閉').click()
  await revealWorkFunctions(page)
  await button(page, '村莊設定').first().click()
  await tab(dialog, '一般設定')
  await expect(destination(dialog)).toHaveCount(0)
  await expect(dialog.locator('.ppt-history-original')).toHaveCount(0)
  await expect(button(dialog, '回到小野摘要')).toHaveCount(0)
  await dialog.getByRole('tab', { name: '職務設定', exact: true }).click()
  await expect(dialog.getByRole('checkbox', { name: '顯示已停用 1', exact: true })).not.toBeChecked()
})
