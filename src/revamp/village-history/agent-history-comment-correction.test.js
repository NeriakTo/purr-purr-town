import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openFunction } from '../app/functions.js'
import { commentCorrectionLabel, openCommentCorrection } from './agent-history-comments.js'

vi.mock('../app/functions.js', () => ({ openFunction: vi.fn() }))

const member = {
  type: 'comment.save', student: { id: '測試學生', seat: 1, name: '測試01' },
  student_id: '測試學生', semester: '114-2',
  changes: [{ field: 'comment', before: '合成原文', after: '合成新文' }],
}
const row = (value, incomplete = false) => ({
  entity: 'student', key: { student_id: member.student_id }, value, incomplete,
})

describe('評語摘要前往更正', () => {
  beforeEach(() => vi.clearAllMocks())

  it('用學生和資料種類組無障礙名稱', () => {
    expect(commentCorrectionLabel(member)).toBe('前往更正：1號 測試01 評語')
    expect(commentCorrectionLabel({ ...member, type: 'comment.set_lock' })).toBe('前往更正：1號 測試01 評語')
    expect(commentCorrectionLabel({ ...member, type: 'comment_assessment.save' })).toBe('前往更正：1號 測試01 評量')
  })

  it('名冊缺少、轉出、空姓名與不完整都拒絕開啟', () => {
    for (const rows of [[], [row({ enrollment_status: 'transferred', name: '測試01' })],
      [row({ enrollment_status: 'archived', name: '測試01' })],
      [row({ enrollment_status: 'enrolled', name: ' ' })], [row({ enrollment_status: 'enrolled', name: '測試01' }, true)]]) {
      expect(openCommentCorrection(member, rows, null, '回到小野摘要')).toBe('暫時找不到這位學生。')
    }
    expect(openFunction).not.toHaveBeenCalled()
  })

  it('在籍學生使用評語助手入口，傳回摘要的焦點來源', () => {
    const opener = {}
    expect(openCommentCorrection(member, [row({ enrollment_status: 'enrolled', name: '測試01' })],
      opener, '回到小野摘要')).toBeUndefined()
    expect(openFunction).toHaveBeenCalledTimes(1)
    expect(openFunction).toHaveBeenCalledWith('comments', {
      returnFocus: opener, backLabel: '回到小野摘要',
      destination: { studentId: member.student_id, semester: member.semester, kind: 'comment',
        changes: [{ field: 'comment', before: '合成原文' }] },
    })
  })
})
