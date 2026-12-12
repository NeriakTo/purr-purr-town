import { openFunction } from '../app/functions.js'
import { commentRoster } from '../comments/comment-model.js'
import { studentLabel } from './agent-history-model.js'

const kinds = {
  'comment.save': 'comment',
  'comment.set_lock': 'lock',
  'comment_assessment.save': 'assessment',
}

export const isCommentCorrection = member => Object.hasOwn(kinds, member.type)

export function commentCorrectionLabel(member) {
  return '前往更正：' + studentLabel(member.student) + (kinds[member.type] === 'assessment' ? ' 評量' : ' 評語')
}

export function openCommentCorrection(member, rows, returnFocus, backLabel) {
  const studentId = member.student_id
  if (!commentRoster(rows).some(student => student.id === studentId)) return '暫時找不到這位學生。'
  const changes = (member.changes ?? []).filter(({ before, after }) => before !== after)
    .map(({ field, before }) => ({ field, before }))
  void openFunction('comments', {
    returnFocus, backLabel,
    destination: { studentId, semester: member.semester, kind: kinds[member.type], changes },
  })
}
