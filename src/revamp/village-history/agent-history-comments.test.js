import { expect, test } from 'vitest'
import * as history from './agent-history-model.js'

const change = (field, before, after) => ({ field, before, after })
const student = { id: '合成學生鍵', name: '測試01', seat: 1 }
const member = (type, changes) => ({
  type, student, changes, student_id: student.id, semester: '115-1', is_new: true, committed: true,
  result: 'correctable', can_undo: false,
})
const comment = member('comment.save', [
  change('motto', '合成舊箴言', '合成新箴言'),
  change('comment', '合成舊評語', ''),
  change('observation', '合成舊觀察', '合成新觀察'),
])
const assessment = member('comment_assessment.save', [
  change('group_activity', '合成舊活動', ''),
  change('courtesy_4', '部分符合', ''),
  change('environment_suggestion', '', '合成環保建議'),
])

test('摘要列出評語欄名與評量分頁和學期，批次標題按人去重', () => {
  expect([history.actionLabel(comment), history.actionLabel(assessment)]).toEqual(['改評語', '改評量'])
  expect([history.commentSubject(comment), history.commentSubject(assessment)]).toEqual([
    '觀察紀錄、評語、箴言 · 115-1', '行為、多元表現 · 115-1',
  ])
  expect(history.commentSubject(member('comment_assessment.save', [assessment.changes[0]]))).toBe('多元表現 · 115-1')
  expect(history.commentSubject(member('comment_assessment.save', [assessment.changes[1]]))).toBe('行為 · 115-1')
  expect(history.commentSubject(member('comment_assessment.save', [assessment.changes[2]]))).toBe('行為 · 115-1')
  const locked = member('comment.set_lock', [change('comment_locked', false, true)])
  const [batch] = history.agentHistoryBatches([{
    batch_id: '合成批次', effective_at: '2026-12-12T02:00:00Z',
    members: [comment, comment, assessment, locked],
  }], '2026-12-12', [])
  expect(batch.summary).toBe('改評語 1 人、鎖定評語 1 人、改評量 1 人')
})

test.each([
  [[change('comment_locked', false, true)], '鎖定評語'],
  [[change('comment_locked', true, false)], '解除鎖定評語'],
  [[change('motto_locked', false, true)], '鎖定箴言'],
  [[change('motto_locked', true, false)], '解除鎖定箴言'],
  [[change('comment_locked', true, false), change('motto_locked', false, true)], '改評語鎖定'],
])('鎖定動作依旗標變化顯示 %j 為 %s', (changes, label) => {
  const row = member('comment.set_lock', changes)
  expect([history.actionLabel(row), history.commentSubject(row)]).toEqual([label, '115-1'])
})
