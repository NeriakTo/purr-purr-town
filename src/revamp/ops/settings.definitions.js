import { InvalidOperationInput, requireCalendarDay, requireText } from './validation.js'

const targetOf = ({ key }) => ({ entity: 'setting', key: { key } })
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function prepare({ key, value }) {
  if (key === 'taskTypes') {
    if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length ||
        value.some(type => typeof type !== 'string' || !type.trim())) {
      throw new InvalidOperationInput('value', '任務類型須為不重複的非空文字')
    }
    for (const type of value) requireText(type, 'value', 1, Infinity)
  } else if (key === 'semesterPeriods') {
    if (!isObject(value) || !Object.values(value).every(isObject)) {
      throw new InvalidOperationInput('value', '學期區間須為物件')
    }
    for (const { start, end } of Object.values(value)) {
      if (start != null) requireCalendarDay(start, 'value')
      if (end != null) requireCalendarDay(end, 'value')
    }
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
