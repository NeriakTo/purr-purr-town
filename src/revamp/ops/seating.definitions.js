import { noTargets } from './registry.js'
import { InvalidOperationInput, requireId, requireText } from './validation.js'

const targetFor = class_id => ({ entity: 'seating', key: { class_id } })
const isMap = value => value !== null && typeof value === 'object'
  && [null, Object.prototype].includes(Object.getPrototypeOf(value))

function dimension(value, field) {
  if (!Number.isInteger(value) || value < 1 || value > 50) {
    throw new InvalidOperationInput(field, '座位尺寸須為 1 到 50 的整數')
  }
}

function versionCondition(expect) {
  if (isMap(expect) && Object.keys(expect).length === 1) {
    if (Number.isSafeInteger(expect.rev) && expect.rev >= 0) return { rev: expect.rev }
    if (Object.hasOwn(expect, 'after_op')) {
      requireId(expect.after_op, 'expect')
      return { after_op: expect.after_op }
    }
  }
  throw new InvalidOperationInput('expect', '須提供看到的版本')
}

function prepare({ class_id: classId, rows, cols, view, seats, objects, custom_objects, expect }) {
  dimension(rows, 'rows')
  dimension(cols, 'cols')
  requireText(view, 'view', 1, 20)
  if (!isMap(seats)) throw new InvalidOperationInput('seats', '座位須為物件')
  if (!isMap(objects)) throw new InvalidOperationInput('objects', '物件位置須為物件')
  if (!Array.isArray(custom_objects)) throw new InvalidOperationInput('custom_objects', '自訂物件須為陣列')
  const ids = Object.values(seats)
  for (const id of ids) requireId(id, 'seats')
  if (new Set(ids).size !== ids.length) throw new InvalidOperationInput('seats', '同一位學生不得重複入座')
  return { classId, payload: { rows, cols, view, seats, objects, custom_objects }, expect: versionCondition(expect) }
}

function describeTargets({ classId }) {
  if (!classId) return noTargets()
  const target = targetFor(classId)
  return { targets: [target], expectTarget: target }
}

export const definitions = [{
  type: 'seating.save',
  prepare,
  describeTargets,
  requiresConnection: false,
  project: ({ classId, payload }) => [{ ...targetFor(classId), value: payload }],
}]
