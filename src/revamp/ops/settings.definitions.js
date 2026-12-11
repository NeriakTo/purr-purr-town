import { InvalidOperationInput, requireCalendarDay, requireText } from './validation.js'

const targetOf = ({ key }) => ({ entity: 'setting', key: { key } })
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export const AGENT_LIMIT_DEFAULTS = Object.freeze({
  max_students_per_call: 5,
  max_students_per_10min: 10,
  max_points_per_tx: 200,
  max_points_per_student_per_day: 300,
  max_pending_held: 5,
})

export const schoolCommentClassKey = 'schoolCommentClass'
export const schoolCommentClassFields = Object.freeze({
  grade: { label: '年級', max: 6 },
  classNum: { label: '班序', max: 30 },
})

export const newSettingKeys = [
  'ruleCategories', 'shopMeta', 'currency', 'agentLimits', 'correctionOverdueGraceDays', 'currentSemester',
  schoolCommentClassKey,
]
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
export const validSchoolCommentNumber = (key, value) =>
  value === null || integer(value, 1, schoolCommentClassFields[key].max)

export function validNewSetting(key, value) {
  switch (key) {
    case 'ruleCategories':
      return Array.isArray(value) && value.every(isObject)
    case 'shopMeta':
      return isObject(value)
    case 'currency':
      return isObject(value) && [value.base, value.tier1, value.tier2].every(isObject)
        && [value.tier1.rate, value.tier2.rate].every(rate => integer(rate, 1, 100000))
    case 'agentLimits':
      return isObject(value) && Object.keys(value).length === Object.keys(AGENT_LIMIT_DEFAULTS).length
        && Object.keys(AGENT_LIMIT_DEFAULTS).every(field => integer(value[field], 1, 100000))
    case 'correctionOverdueGraceDays':
      return integer(value, 0, 365)
    case 'currentSemester':
      return value === null || (typeof value === 'string' && /^[0-9]{2,3}-[12]$/.test(value))
    case schoolCommentClassKey:
      return isObject(value) && Object.keys(value).length === 2 &&
        Object.keys(schoolCommentClassFields).every(key => Object.hasOwn(value, key) && validSchoolCommentNumber(key, value[key]))
    default:
      return false
  }
}

function prepare({ key, value }) {
  if (key === 'taskTypes' || key === 'subjects') {
    if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length ||
        value.some(type => typeof type !== 'string' || !type.trim())) {
      const label = key === 'taskTypes' ? '任務類型' : '科目'
      throw new InvalidOperationInput('value', label + '須為不重複的非空文字')
    }
    if (key === 'subjects' && value.length > 50) {
      throw new InvalidOperationInput('value', '科目最多 50 個')
    }
    const maxLength = key === 'subjects' ? 50 : Infinity
    for (const type of value) requireText(type, 'value', 1, maxLength)
  } else if (key === 'semesterPeriods') {
    if (!isObject(value) || !Object.values(value).every(isObject)) {
      throw new InvalidOperationInput('value', '學期區間須為物件')
    }
    for (const { start, end } of Object.values(value)) {
      if (start != null) requireCalendarDay(start, 'value')
      if (end != null) requireCalendarDay(end, 'value')
    }
  } else if (key === 'dutyJobId') {
    if (value !== null && (typeof value !== 'string' || value.length === 0)) {
      throw new InvalidOperationInput('value', '值日職務須為非空文字或空值')
    }
  } else if (newSettingKeys.includes(key)) {
    if (!validNewSetting(key, value)) throw new InvalidOperationInput('value', '無效的村莊設定值')
  } else {
    throw new InvalidOperationInput('key', '無效的村莊設定鍵')
  }
  return { payload: { key, value }, expect: 'auto' }
}

export const definitions = [{
  type: 'setting.set',
  prepare,
  describeTargets({ payload }) {
    const target = targetOf(payload)
    return { expectTarget: target, targets: [target], subject: target }
  },
  project: ({ payload }) => [{ ...targetOf(payload), value: { value: payload.value } }],
}]
