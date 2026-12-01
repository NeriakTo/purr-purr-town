import { expect, test } from 'vitest'
import { demoCommentRows } from './demo-comments.js'

test('示範情境含兩學期、單鎖、雙鎖與可關聯的建議稿', () => {
  const rows = demoCommentRows()
  const comments = rows.filter(row => row.entity === 'comment')
  expect(new Set(comments.map(row => row.key.semester)).size).toBe(2)
  expect(comments).toEqual(expect.arrayContaining([
    expect.objectContaining({ value: expect.objectContaining({ comment_locked: true, motto_locked: false }) }),
    expect.objectContaining({ value: expect.objectContaining({ comment_locked: true, motto_locked: true }) }),
    expect.objectContaining({ value: expect.objectContaining({ suggestion: expect.objectContaining({ request_op_id: expect.any(String) }) }) }),
  ]))
  expect(rows).toContainEqual(expect.objectContaining({ entity: 'setting', key: { key: 'currentSemester' } }))
})
