import { validAssessmentField } from '../comments/comment-assessment-fields.js'
import { commentKey, prepareComment } from './comment.definitions.js'
import { InvalidOperationInput } from './validation.js'

export const assessmentEntity = 'comment_assessment'
export const saveAssessmentType = 'comment_assessment.save'
const target = payload => ({ entity: assessmentEntity, key: commentKey(payload) })

export const definitions = [{
  type: saveAssessmentType,
  prepare(input) {
    const { student_id: _student, semester: _semester, expect: _expect, ...fields } = input
    const entries = Object.entries(fields)
    if (!entries.length) throw new InvalidOperationInput('payload', '須有至少一個變動欄位')
    for (const [key, value] of entries) {
      if (!validAssessmentField(key, value)) throw new InvalidOperationInput(key, '評量欄位或內容不正確')
    }
    return prepareComment(input, Object.keys(fields))
  },
  describeTargets: operation => ({ targets: [target(operation.payload)] }),
  project(operation) {
    const { student_id: _student, semester: _semester, ...value } = operation.payload
    return [{ ...target(operation.payload), value }]
  },
}]
