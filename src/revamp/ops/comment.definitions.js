import { InvalidOperationInput, requireId, requireText } from './validation.js'

export const commentLimits = Object.freeze({ observation: 5000, comment: 2000, motto: 200 })
export const commentLockFields = Object.freeze(['comment_locked', 'motto_locked'])
export const validCommentSemester = value => typeof value === 'string' && /^[0-9]{2,3}-[12]$/.test(value)

export function versionCondition(expect) {
  if (expect && !Array.isArray(expect) && Object.keys(expect).length === 1) {
    if (Number.isSafeInteger(expect.rev) && expect.rev >= 0) return { rev: expect.rev }
    if (Object.hasOwn(expect, 'after_op')) {
      requireId(expect.after_op, 'expect')
      return { after_op: expect.after_op }
    }
  }
  throw new InvalidOperationInput('expect', '須提供看到的版本')
}

export function prepareComment({ student_id, semester, expect, ...fields }, allowed) {
  requireId(student_id, 'student_id')
  if (!validCommentSemester(semester)) throw new InvalidOperationInput('semester', '學期格式不正確')
  if (Object.keys(fields).some(field => !allowed.includes(field))) {
    throw new InvalidOperationInput('payload', '有無法寫入的欄位')
  }
  return { payload: { student_id, semester, ...fields }, expect: versionCondition(expect) }
}

export const commentKey = ({ student_id, semester }) => ({ student_id, semester })
const targetOf = payload => ({ entity: 'comment', key: commentKey(payload) })
export const describeComment = ({ payload }) => ({ targets: [targetOf(payload)] })
export const projectComment = ({ payload }, value) => [{ ...targetOf(payload), value }]

function prepareSave(input) {
  const fields = Object.keys(commentLimits).filter(field => Object.hasOwn(input, field))
  if (!fields.length) throw new InvalidOperationInput('payload', '須有至少一個變動欄位')
  for (const field of fields) requireText(input[field], field, 0, commentLimits[field])
  return prepareComment(input, fields)
}

function prepareLock(input) {
  for (const field of commentLockFields) {
    if (typeof input[field] !== 'boolean') throw new InvalidOperationInput(field, '須填鎖定狀態')
  }
  return prepareComment(input, commentLockFields)
}

export const definitions = [
  { type: 'comment.save', prepare: prepareSave, describeTargets: describeComment,
    project(operation) {
      const { student_id: _student, semester: _semester, ...fields } = operation.payload
      return projectComment(operation, fields)
    } },
  { type: 'comment.set_lock', prepare: prepareLock, describeTargets: describeComment,
    project: operation => projectComment(operation, {
      comment_locked: operation.payload.comment_locked, motto_locked: operation.payload.motto_locked,
    }) },
]
