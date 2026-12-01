import { expect, test } from 'vitest'
import { generationOutcome, generationEligible, suggestionFields, suggestionFor } from './comment-generation.js'

const key = { student_id: '測試01', semester: '114-2' }
const request = { op_id: '測試請求', payload: key }
const accepted = { ...request, type: 'comment.request_generation', class_seq: 4 }
const result = { type: 'comment.apply_generated', actor_kind: 'system', class_seq: 6,
  payload: { ...key, request_op_id: request.op_id, comment: '測試結果' } }
const row = { value: { generation_status: 'idle' } }

test('結算要同一請求與同列的系統結果，完整讀過才判斷缺證據', () => {
  expect(generationOutcome(request, [accepted, result], row, 5)).toMatchObject({ kind: 'waiting' })
  expect(generationOutcome(request, [accepted, result], row, 6)).toMatchObject({ kind: 'done', result })
  expect(generationOutcome(request, [accepted, result], row, 6, { result: { noop: true } })).toEqual({ kind: 'unknown' })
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
  expect(generationOutcome(request, [accepted, { ...result, payload: { ...result.payload, error: 'WALLE_BUSY' } }], row, 6))
    .toMatchObject({ kind: 'busy' })
  expect(generationOutcome(request, [accepted, { ...result, payload: { ...result.payload, error: '測試未知錯誤' } }], row, 6))
    .toMatchObject({ kind: 'failed', message: '評語產生失敗，請重按產生' })
})

test('單鎖仍可生成與採用另一欄，批次跳過完成與在途', () => {
  const student = { expect: { rev: 1 }, projected: { observation: '測試觀察', motto_locked: true }, confirmed: {} }
  expect(generationEligible(student, true)).toBe(true)
  expect(generationEligible({ ...student, projected: { ...student.projected, comment_locked: true } }, true)).toBe(false)
  expect(generationEligible({ ...student, completed: true }, true)).toBe(false)
  expect(generationEligible({ ...student, projected: { ...student.projected, generation_status: 'generating' } }, true)).toBe(false)
  expect(suggestionFields(student.projected, { comment: '測試評語', motto: '測試箴言' })).toEqual({ comment: '測試評語' })
  const candidate = { ...result.payload }
  const person = { ...student, id: key.student_id, confirmed: { suggestion: candidate } }
  const operationId = '測試採用'
  const marker = { draft: { kind: 'comment-suggestion', studentId: person.id, semester: key.semester,
    requestId: request.op_id, operationId } }
  const scopeData = { stream: [result], drafts: [marker], state: { readSyncedSeq: 8 }, queued: [{ op_id: operationId }] }
  expect(suggestionFor(scopeData, person, key.semester)).toEqual({ candidate, pending: true })
  const confirmed = { ...scopeData, stream: [...scopeData.stream,
    { type: 'comment.save', op_id: operationId, payload: key, class_seq: 7 }], queued: [] }
  expect(suggestionFor(confirmed, person, key.semester)).toBeNull()
  expect(suggestionFor({ ...confirmed, drafts: [] }, person, key.semester)).toEqual({ candidate, pending: false })
  expect(suggestionFor({ ...scopeData, queued: [] }, person, key.semester)).toEqual({ candidate, pending: false })
  const newer = { ...result, payload: { ...candidate, request_op_id: '測試新請求' }, class_seq: 8 }
  expect(suggestionFor({ ...scopeData, stream: [result, newer] }, person, key.semester)).toBeNull()
})
