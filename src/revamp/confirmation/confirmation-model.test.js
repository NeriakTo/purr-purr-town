import { expect, it } from 'vitest'
import { describeResultRow } from '../checkin-result/result-model.js'
import { canRecord, cardIndex, cardState } from '../student-mode/student-mode-model.js'

const taskId = '作業甲'
const studentId = '學生甲'
const key = { task_id: taskId, student_id: studentId }
const submission = {
  entity: 'submission', key, rev: 2, last_op_id: '已成立',
  value: { status: 'missing', assignment_active: true }, pendingOperations: [],
}
const historical = status => ({ entity: 'confirmation', value: { ...key, kind: 'leader_proposal', status } })
const card = (rows, owned = []) => cardState(cardIndex(rows, new Set(owned), taskId), studentId)

it('只以同作業同學生的正式繳交及最新待送呈現，歷史確認與小野不混入', () => {
  const rows = [historical('pending'), historical('rejected'), historical('superseded'),
    { entity: 'confirmation', value: { kind: 'agent_held', status: 'pending' } }, submission]
  expect(card(rows)).toMatchObject({ text: '缺交', canMark: false })
  const predicted = { ...submission, pendingOperations: [{ op_id: '本次', status: 'queued' }],
    value: { ...submission.value, status: 'late' } }
  expect(card([...rows, predicted], ['本次'])).toMatchObject({ text: '遲交，待送', canMark: true, canWithdraw: true })
  expect(card([submission, { ...predicted, key: { ...key, task_id: '作業乙' } }], ['本次']).text).toBe('缺交')
})

it('資料未載齊和老師的待送不開放學生改點，學生原筆才可接續', () => {
  expect(canRecord(card([{ ...submission, incomplete: true }], ['已成立']), 'late')).toBe(false)
  const pending = { ...submission, pendingOperations: [{ op_id: '下一筆', status: 'queued' }] }
  expect(canRecord(card([pending], ['已成立']), 'pending')).toBe(false)
  expect(canRecord(card([pending], ['下一筆']), 'pending')).toBe(true)
})

it('舊拒收證據留在結果並用一般拒收提示，無專用去處', () => {
  for (const original of [{ phase: 'rejected', proposalConflict: true },
    { phase: 'rejected', code: 'STALE_STATE' }]) {
    expect(describeResultRow({ automatic: true, original }, { restored: true }))
      .toMatchObject({ group: 'failed', label: '沒送成', reason: '資料已更新', path: null })
  }
})
