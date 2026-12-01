import { expect, test, vi } from 'vitest'
import { buildComments, commentVersion, exportCommentRows } from './comment-model.js'

const student = (id, seat, status = 'enrolled', extra = {}) => ({
  entity: 'student', key: { student_id: id }, value: { name: id, seat_number: seat, enrollment_status: status, ...extra },
})
const comment = (id, semester, value, rev = 1) => ({ entity: 'comment', key: { student_id: id, semester }, value, rev })

test('學期及座號排序、在籍口徑、鎖定和確認兩欄完成分開', () => {
  const confirmed = [
    student('測試02', 2), student('測試01', 1), student('測試03', null),
    student('測試04', 4, 'home_study'), student('測試05', 5, 'transferred'),
    { entity: 'setting', key: { key: 'currentSemester' }, value: { value: '114-2' } },
    comment('測試01', '114-2', { observation: '測試觀察', motto: '測試箴言', comment: '測試評語', motto_locked: true }),
    comment('測試02', '114-2', { generation_status: 'idle', comment: '只有評語' }),
    comment('測試01', '113-1', { comment: '測試舊評語' }),
  ]
  const rows = confirmed.map(row => row.key?.student_id === '測試02' && row.entity === 'comment'
    ? { ...row, value: { ...row.value, motto: '待送箴言' } } : row)
  const model = buildComments({ confirmed, rows, knownMissing: true })
  expect(model).toMatchObject({
    semester: '114-2', semesters: ['114-2', '113-1'], completed: 1, noted: 1, locked: 1,
    students: [{ id: '測試01', seat: 1 }, { id: '測試02', seat: 2 }, { id: '測試03' }],
  })
  expect(exportCommentRows(model.students)).toEqual([
    [1, '測試01', '測試觀察', '測試評語', '測試箴言'],
    [2, '測試02', '', '只有評語', ''], ['', '測試03', '', '', ''],
  ])
  vi.useFakeTimers()
  try {
    for (const [date, semester] of [[new Date(2026, 0, 1), '114-1'], [new Date(2026, 1, 1), '114-2'], [new Date(2026, 7, 1), '115-1']]) {
      vi.setSystemTime(date)
      expect(buildComments({ confirmed: [], rows: [], knownMissing: true }).semester).toBe(semester)
    }
  } finally {
    vi.useRealTimers()
  }
})

test('缺版本只讀，已知空列為零，同列待送與取消分別處理', () => {
  expect(commentVersion(undefined, false)).toBeNull()
  expect(commentVersion(undefined, true)).toEqual({ rev: 0 })
  expect(commentVersion({ rev: 3, incomplete: true }, true)).toBeNull()
  expect(commentVersion({ rev: 3, pendingOperations: [{ status: 'cancelling', op_id: '測試操作' }] }, true)).toBeNull()
  expect(commentVersion({ rev: 3 })).toEqual({ rev: 3 })
  expect(commentVersion({ pendingOperations: [{ status: 'queued', op_id: '測試操作' }] })).toEqual({ after_op: '測試操作' })
})
