import { expect, it } from 'vitest'
import { ruleRepeatNotice } from './passbook-model.js'

const scope = { accountId: 'account-a', classId: 'room-a' }
const student_id = 'student-a'
const rule_id = 'rule-a'
const operation = { op_id: 'current-op', type: 'points.apply_rule', payload: { student_id, rule_id } }
const receivedAt = Date.parse('2026-11-15T01:00:00Z')
const warning = {
  code: 'POSSIBLE_DUPLICATE', student_id, rule_id,
  prior_op_id: 'earlier-op', prior_actor_kind: 'agent', prior_at: '2026-11-15T00:56:15Z',
}
const receipt = { ...scope, op_id: operation.op_id, outcome: 'committed', warnings: [warning], receivedAt }

it('小野先記，按收件時間無條件捨去分鐘', () => {
  expect(ruleRepeatNotice(scope, operation, receipt)).toBe('小野 3 分鐘前也記過這一條，可能重複')
})

it('另一位老師先記，不到一分鐘仍顯示一分鐘', () => {
  const warnings = [{ ...warning, prior_actor_kind: 'teacher', prior_at: '2026-11-15T00:59:30Z' }]
  expect(ruleRepeatNotice(scope, operation, { ...receipt, warnings })).toBe('另一位老師 1 分鐘前也記過這一條，可能重複')
})

it('自己先記時正式收據沒有重複警告', () => {
  expect(ruleRepeatNotice(scope, operation, { ...receipt, warnings: [] })).toBeNull()
})

it('十分鐘整提示，超過十分鐘不提示', () => {
  const warnings = [{ ...warning, prior_at: '2026-11-15T00:50:00Z' }]
  expect(ruleRepeatNotice(scope, operation, { ...receipt, warnings })).toBe('小野 10 分鐘前也記過這一條，可能重複')
  expect(ruleRepeatNotice(scope, operation, { ...receipt, warnings, receivedAt: receivedAt + 1 })).toBeNull()
})

it.each([{ student_id: 'student-b' }, { rule_id: 'rule-b' }, { code: 'OTHER' }])(
  '排除條件不符的警告 %j', patch => {
    expect(ruleRepeatNotice(scope, operation, { ...receipt, warnings: [{ ...warning, ...patch }] })).toBeNull()
  },
)

it.each([{ accountId: 'account-b' }, { classId: 'room-b' }, { op_id: 'other-op' }, { outcome: 'rejected' }])(
  '排除範圍不符或未成立的通知 %j', patch => {
    expect(ruleRepeatNotice(scope, operation, { ...receipt, ...patch })).toBeNull()
  },
)
it('不採無效或晚於收件時間的前筆時間，也不採其他操作的警告', () => {
  const warnings = [
    { ...warning, prior_at: 'invalid' },
    { ...warning, prior_at: '2026-11-15T01:00:01Z' },
  ]
  expect(ruleRepeatNotice(scope, operation, { ...receipt, warnings })).toBeNull()
  expect(ruleRepeatNotice(scope, { ...operation, type: 'points.adjust' }, receipt)).toBeNull()
})
