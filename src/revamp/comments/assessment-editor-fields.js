import { behaviorGroups, behaviorRatings, recordFields } from './comment-assessment-fields.js'

const recordPrefixes = {
  school_service: '公共服務紀錄－',
  community_service: '公共服務紀錄－',
  school_performance: '校內外特殊表現－',
  external_performance: '校內外特殊表現－',
}

export const assessmentPanels = {
  behavior: {
    label: '行為',
    fields: behaviorGroups.flatMap(({ label, items, suggestionKey }) => [
      ...items, { key: suggestionKey, label: '【' + label + '】具體建議' },
    ]),
  },
  records: {
    label: '多元表現',
    fields: recordFields.map(({ key, label }) => ({
      key, label: (recordPrefixes[key] ?? '') + label,
    })),
  },
}

export const assessmentLabels = Object.fromEntries(Object.values(assessmentPanels)
  .flatMap(({ fields }) => fields.map(({ key, label }) => [key, label])))

export const defaultRating = behaviorRatings[1]
export const ratingFields = behaviorGroups.flatMap(({ items }) => items.map(({ key }) => key))

export function sameAssessmentBasis(a, b) {
  return Boolean(a && b && a.rev === b.rev && a.after_op === b.after_op)
}
