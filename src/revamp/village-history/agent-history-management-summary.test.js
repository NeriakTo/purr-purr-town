import { expect, test } from 'vitest'
import { agentHistoryBatches } from './agent-history-model.js'

const student = seat => ({ id: String(seat), seat, name: '測試0' + seat })
const setting = key => ({ type: 'setting.set', setting: { key } })
const payroll = (type, ...seats) => ({ type, students: seats.map(student), paid: seats.map(seat => ({ student: student(seat) })) })
const duty = date => ({ type: 'duty.set', date })
const job = (type, id, changes) => ({ type, job: { id, title: '合成職務' }, changes })
const rule = (type, id, changes) => ({ type, rule: { id, name: '合成規則' }, changes })
const added = [{ field: 'name', after: '合成名稱' }]
const edited = [{ field: 'name', before: '合成名稱', after: '合成新名稱' }]

function summary(...members) {
  const batch = {
    batch_id: '合成批次', effective_at: '2026-12-11T12:00:00+08:00',
    members: members.map(member => ({ is_new: true, committed: true, student: null, ...member })),
  }
  return agentHistoryBatches([batch], '2026-12-11', [])[0].summary
}

test('設定批次只列一次動作名稱', () => {
  expect(summary(setting('taskTypes'), setting('taskTypes'))).toBe('改任務類型')
})

test('發薪依學生去重，全部跳過仍保有動作名稱', () => {
  expect(summary(payroll('payroll.run', 1, 2), payroll('payroll.run', 2, 3))).toBe('發放薪資 3 人')
  expect(summary(payroll('payroll.run'))).toBe('發放薪資')
  expect(summary(payroll('duty.pay'))).toBe('發放值日薪資')
})

test('規則依各動作與規則編號去重', () => {
  expect(summary(rule('rule.retire', '甲'), rule('rule.save', '甲', edited), rule('rule.save', '乙', edited),
    rule('rule.save', '乙', edited))).toBe('改規則 2 條、停用規則 1 條')
})

test('值日與指派分別依日期及學生去重', () => {
  expect(summary(duty('2026-12-10'), duty('2026-12-11'), duty('2026-12-11'))).toBe('設定值日生 2 天')
  expect(summary({ ...job('job.set_assignees', '甲'), students: [student(1), student(2), student(2)] }))
    .toBe('指派村民 2 人')
})

test('管理動作依指定順序接在既有摘要後', () => {
  const members = [
    { type: 'points.adjust', amount: 3, student: student(1) },
    { type: 'product.retire', product: { id: '合成商品' } },
    { type: 'seating.save' },
    payroll('payroll.run', 1), payroll('duty.pay', 2), duty('2026-12-11'),
    job('job.save', '甲', [{ field: 'title', after: '合成職務' }]),
    job('job.save', '乙', [{ field: 'title', before: '合成舊職務', after: '合成職務' }]), job('job.retire', '乙'),
    { ...job('job.set_assignees', '甲'), students: [student(1)] },
    rule('rule.save', '甲', added), rule('rule.save', '乙', edited), rule('rule.retire', '乙'),
    ...['taskTypes', 'semesterPeriods', 'currentSemester', 'schoolCommentClass', 'ruleCategories',
      'shopMeta', 'currency', 'correctionOverdueGraceDays', 'dutyJobId'].map(setting),
  ]
  expect(summary(...members.reverse())).toBe([
    '加分 1 人', '停用商品 1 項', '調整座位表', '發放薪資 1 人', '發放值日薪資 1 人',
    '設定值日生 1 天', '新增職務 1 項', '改職務 1 項', '停用職務 1 項', '指派村民 1 人',
    '新增規則 1 條', '改規則 1 條', '停用規則 1 條', '改任務類型', '改學期區間',
    '改當前學期', '改年級和班序', '改類別管理', '改商店資訊', '改貨幣設定', '改逾期寬限天數', '改值日職務',
  ].join('、'))
})

test('未成立的發薪與設定保留空批次說法', () => {
  expect(summary({ ...payroll('payroll.run'), committed: false }, { ...setting('taskTypes'), committed: false }))
    .toBe('沒有記錄成立')
})
