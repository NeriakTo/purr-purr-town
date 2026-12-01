import { expect, test } from 'vitest'
import { generationOutcome, generationEligible, suggestionFields } from './comment-generation.js'

const key = { student_id: '測試01', semester: '114-2' }
const request = { op_id: '測試請求', payload: key }
const accepted = { ...request, type: 'comment.request_generation', class_seq: 4 }
const result = { type: 'comment.apply_generated', actor_kind: 'system', class_seq: 6,
  payload: { ...key, request_op_id: request.op_id, comment: '測試結果' } }
const row = { value: { generation_status: 'idle' } }

test('結算要同一請求與同列的系統結果，完整讀過才判斷缺證據', () => {
  expect(generationOutcome(request, [accepted, result], row, 5)).toMatchObject({ kind: 'waiting' })
  expect(generationOutcome(request, [accepted, result], row, 6)).toMatchObject({ kind: 'done', result })
  for (const foreign of [
    { ...result, actor_kind: 'teacher' },
    { ...result, payload: { ...result.payload, semester: '114-1' } },
    { ...result, payload: { ...result.payload, request_op_id: '舊請求' } },
  ]) {
    expect(generationOutcome(request, [accepted, foreign], row, 6)).toMatchObject({ kind: 'unknown' })
  }
  expect(generationOutcome(request, [accepted], { value: { generation_status: 'generating' } }, 6))
    .toMatchObject({ kind: 'waiting' })
  expect(generationOutcome(request, [accepted, { ...result, payload: { ...result.payload, error: '評語產生功能尚未啟用' } }], row, 6))
    .toMatchObject({ kind: 'disabled' })
})

test('單鎖仍可生成與採用另一欄，批次跳過完成與在途', () => {
  const student = { expect: { rev: 1 }, projected: { observation: '測試觀察', motto_locked: true }, confirmed: {} }
  expect(generationEligible(student, true)).toBe(true)
  expect(generationEligible({ ...student, projected: { ...student.projected, comment_locked: true } }, true)).toBe(false)
  expect(generationEligible({ ...student, completed: true }, true)).toBe(false)
  expect(generationEligible({ ...student, projected: { ...student.projected, generation_status: 'generating' } }, true)).toBe(false)
  expect(suggestionFields(student.projected, { comment: '測試評語', motto: '測試箴言' })).toEqual({ comment: '測試評語' })
})
