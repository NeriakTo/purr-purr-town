import { expect, test } from 'vitest'
import { actionLabel } from './agent-history-model.js'

test.each([
  ['payroll.run', {}, '發放薪資'],
  ['duty.pay', { date: '2026-12-07' }, '發放值日薪資'],
  ['duty.set', { date: '2026-12-07', changes: [{ field: 'roster', after: [] }] }, '設定值日生'],
  ['job.save', { changes: [{ field: 'title', after: '合成職務' }] }, '新增職務'],
  ['job.save', { changes: [{ field: 'title', before: '合成職務', after: '合成新職務' }] }, '改職務'],
  ['job.retire', { changes: [{ field: 'disabled', before: false, after: true }] }, '停用職務'],
  ['job.set_assignees', { changes: [{ field: 'assignees', before: [], after: [] }] }, '指派村民'],
  ['rule.save', { changes: [{ field: 'name', after: '合成規則' }] }, '新增規則'],
  ['rule.save', { changes: [{ field: 'amount', before: 2, after: 3 }] }, '改規則'],
  ['rule.retire', { changes: [{ field: 'disabled', before: false, after: true }] }, '停用規則'],
  ['setting.set', { setting: { key: 'taskTypes' } }, '改任務類型'],
  ['setting.set', { setting: { key: 'semesterPeriods' } }, '改學期區間'],
  ['setting.set', { setting: { key: 'ruleCategories' } }, '改類別管理'],
  ['setting.set', { setting: { key: 'shopMeta' } }, '改商店資訊'],
  ['setting.set', { setting: { key: 'currency' } }, '改貨幣設定'],
  ['setting.set', { setting: { key: 'correctionOverdueGraceDays' } }, '改逾期寬限天數'],
  ['setting.set', { setting: { key: 'currentSemester' } }, '改當前學期'],
  ['setting.set', { setting: { key: 'dutyJobId' } }, '改值日職務'],
  ['setting.set', { setting: { key: 'schoolCommentClass' } }, '改年級和班序'],
])('%s 顯示對應的產品動作（案例 %#）', (type, fields, label) => {
  expect(actionLabel({ type, ...fields })).toBe(label)
})
