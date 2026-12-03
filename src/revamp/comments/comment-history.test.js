import { expect, test } from 'vitest'
import { alignCommentHistory, appendCommentHistory, generatedCommentChange, stepCommentHistory } from './comment-history.js'

test.each(['', '測試舊評語'])('基線 %j 與第 15、16 次寫入，兩端各可走 14 次', base => {
  let history
  let current = base
  for (let i = 1; i <= 16; i++) {
    const next = '測試' + i
    history = appendCommentHistory(history, current, next)
    current = next
    if (i >= 14) {
      let earliest = history
      for (let j = 0; j < 14; j++) earliest = stepCommentHistory(earliest, -1)
      expect(earliest.values[earliest.index]).toBe(i === 14 ? base : '測試' + (i - 14))
      expect(stepCommentHistory(earliest, -1)).toBeNull()
      let latest = earliest
      for (let j = 0; j < 14; j++) latest = stepCommentHistory(latest, 1)
      expect(latest).toEqual(history)
      expect(stepCommentHistory(latest, 1)).toBeNull()
    }
  }
})

test('同字保留重做、清空與換行是真差異，外部變更重建基線', () => {
  const history = appendCommentHistory(undefined, '測試原稿', '')
  const previous = stepCommentHistory(history, -1)
  expect(appendCommentHistory(previous, '測試原稿', '測試原稿')).toBe(previous)
  expect(stepCommentHistory(previous, 1)).toEqual(history)
  const branch = appendCommentHistory(previous, '測試原稿', '測試\n多行 ')
  expect(branch.values).toEqual(['測試原稿', '測試\n多行 '])
  expect(stepCommentHistory(branch, 1)).toBeNull()
  expect(alignCommentHistory(branch, '測試他機')).toEqual({ values: ['測試他機'], index: 0 })
})

test('生成歷史需同一請求確實寫進確認正文，略過建議稿、鎖定、同值與說明欄', () => {
  const request = { op_id: '測試請求', payload: { student_id: '測試01', semester: '114-2' } }
  const result = { op_id: '測試結果', payload: { ...request.payload, request_op_id: request.op_id, comment: '測試生成' } }
  const row = { last_op_id: result.op_id, value: { comment: '測試生成' } }
  expect(generatedCommentChange(request, result, row, '測試原稿')).toBe('測試生成')
  expect(generatedCommentChange(request, result, row, '測試生成')).toBeNull()
  expect(generatedCommentChange(request, { ...result, payload: { ...result.payload, semester: '114-1' } }, row, '')).toBeNull()
  expect(generatedCommentChange(request, { ...result, payload: { ...request.payload, motto: '測試箴言' } }, row, '')).toBeNull()
  expect(generatedCommentChange(request, { ...result, payload: { ...result.payload, error: '測試失敗' } }, row, '')).toBeNull()
  expect(generatedCommentChange(request, result, { ...row, last_op_id: '測試他機' }, '')).toBeNull()
  expect(generatedCommentChange(request, result, { ...row, value: { comment: '測試他機' } }, '')).toBeNull()
  expect(generatedCommentChange(request, result, { ...row, value: { ...row.value, comment_locked: true } }, '')).toBeNull()
  expect(generatedCommentChange(request, result, { ...row, value: { ...row.value, suggestion: result.payload } }, '')).toBeNull()
  expect(generatedCommentChange(request, result, { rev: 9, value: row.value }, '', 7)).toBe('測試生成')
  expect(generatedCommentChange(request, result, { rev: 10, value: row.value }, '', 7)).toBeNull()
})
