import { conflictMessage, hasCommentText } from './comment-model.js'

export const statusIcons = { 已完成: '✓', 已鎖定: '▣', 待送: '◷', 生成中: '◌', 還沒輪到: '◷', 有建議稿: '▤', 未填: '○' }
export const termLabel = semester => {
  const [year, period] = semester.split('-')
  return year + '學年 第' + period + '學期'
}

export function rowStatus(person, attention, suggestion, waiting) {
  const { projected } = person
  if (attention.length) return conflictMessage(attention.at(-1).code)
  if (suggestion) return '有建議稿'
  if (projected.generation_status === 'generating') return '生成中'
  if (waiting) return '還沒輪到'
  if (person.projectedRow?.pendingOperations?.length) return '待送'
  if (person.completed) return '已完成'
  if (projected.comment_locked || projected.motto_locked) return '已鎖定'
  return hasCommentText(projected.observation) ? '' : '未填'
}

export const rowKey = (person, semester) => ({ student_id: person.id, semester })
export const sameKey = (payload, person, semester) => payload.student_id === person.id && payload.semester === semester
export const matchesSearch = (student, query) => student.name.includes(query) ||
  (student.seat != null && String(student.seat).includes(query))
