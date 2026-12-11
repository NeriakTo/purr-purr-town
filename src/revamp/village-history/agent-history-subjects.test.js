import { expect, test } from 'vitest'
import { agentHistoryBatches } from './agent-history-model.js'

const setting = key => ({ type: 'setting.set', setting: { key } })
const exemption = (type, seat) => ({ type, student: { id: String(seat), seat, name: '測試0' + seat } })
const subjects = setting('subjects')
const exempt = seat => exemption('student.set_exempt_subjects', seat)

function summary(...members) {
  const batch = {
    batch_id: '合成批次', effective_at: '2026-12-08T00:00:00+08:00',
    members: members.map(member => ({ is_new: true, committed: true, ...member })),
  }
  return agentHistoryBatches([batch], '2026-12-08', [])[0].summary
}

test('單獨改科目的批次標題列出改科目', () => {
  expect(summary(subjects)).toBe('改科目')
})

test('不用交的科目依村民計數並接在既有種類之後', () => {
  expect(summary(exempt(1), exempt(2))).toBe('改不用交的科目 2 人')
  expect(summary(subjects, exempt(2), setting('taskTypes'), exemption('student.set_exempt_rules', 1))).toBe(
    '改自動免交規則 1 人、改不用交的科目 1 人、改任務類型、改科目')
})
