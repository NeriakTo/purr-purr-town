import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { resolveExpectInTransaction } from '../storage/queue-storage.js'
import { InvalidOperationInput, requireId, requireText } from './validation.js'

const studentTarget = student_id => ({ entity: 'student', key: { student_id } })
const groupTarget = group_key => ({ entity: 'group', key: { group_key } })

// Registry 的本機交易檢查只收到 payload。以同一物件取得頂層版本，線上 payload 保持原合約。
const saveExpects = new WeakMap()

function versionCondition(expect, field) {
  if (expect && typeof expect === 'object' && !Array.isArray(expect) && Object.keys(expect).length === 1) {
    if (Number.isSafeInteger(expect.rev) && expect.rev >= 0) return { rev: expect.rev }
    if (Object.hasOwn(expect, 'after_op')) {
      requireId(expect.after_op, field)
      return { after_op: expect.after_op }
    }
  }
  throw new InvalidOperationInput(field, '須提供看到的版本')
}

function prepareAssignment({ items }) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 200) {
    throw new InvalidOperationInput('items', '須提供 1 到 200 位不同村民')
  }
  const seen = new Set()
  const assignments = items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new InvalidOperationInput('items', '每位村民須提供有效的分配項目')
    }
    const { student_id, group_key, expect } = item
    requireId(student_id, 'items')
    requireText(group_key, 'items', 1, 50)
    if (seen.has(student_id)) throw new InvalidOperationInput('items', '不得重複分配同一位村民')
    seen.add(student_id)
    return { student_id, group_key, expect: versionCondition(expect, 'items') }
  })
  return { payload: { items: assignments } }
}

function prepareSave({ group_key, name, leader_student_id, expect }) {
  requireText(group_key, 'group_key', 1, 50)
  if (group_key === 'unassigned') throw new InvalidOperationInput('group_key', '待分配沒有小隊資料')
  requireText(name, 'name', 1, 100)
  if (!name.trim()) throw new InvalidOperationInput('name', '小隊名稱不能空白')
  const payload = { group_key, name }
  if (leader_student_id !== undefined) {
    if (leader_student_id !== null) requireId(leader_student_id, 'leader_student_id')
    payload.leader_student_id = leader_student_id
  }
  const version = versionCondition(expect, 'expect')
  saveExpects.set(payload, version)
  return { payload, expect: version }
}

function describeAssignment({ payload }) {
  return { targets: payload.items.map(item => studentTarget(item.student_id)) }
}

function describeSave({ payload }) {
  const target = groupTarget(payload.group_key)
  // 版本只有草稿能給，避免通用異常重套流程用新版本重送原內容。
  return { targets: [target], subject: target }
}

function projectAssignment({ payload }, readValue) {
  return payload.items.flatMap(({ student_id, group_key }) => {
    const target = studentTarget(student_id)
    return readValue(target.entity, target.key)
      ? [{ ...target, value: { group_key: group_key === 'unassigned' ? null : group_key } }]
      : []
  })
}

function projectSave({ payload }, readValue) {
  const { group_key, leader_student_id, name } = payload
  const target = groupTarget(group_key)
  const value = { name }
  if (leader_student_id !== undefined) value.leader_student_id = leader_student_id
  else if (!readValue(target.entity, target.key)) value.leader_student_id = null
  return [{ ...target, value }]
}

async function versionMatches(tx, scope, target, expected) {
  const current = await resolveExpectInTransaction(tx, scope, target)
  if (Object.hasOwn(current, 'after_op')) return current.after_op === expected.after_op
  if (Object.hasOwn(expected, 'rev')) return current.rev === expected.rev
  // 待送的前筆可能已成立。只有收據證明仍是同一列版本時才接受原條件。
  const rows = await listConfirmedRowsByEntityInTransaction(tx, scope, target.entity)
  return rows.some(row => Object.entries(target.key).every(([key, value]) => row.key[key] === value)
    && !row.incomplete && row.last_op_id === expected.after_op)
}

async function checkAssignment(tx, scope, { items }) {
  for (const { student_id, expect } of items) {
    if (!await versionMatches(tx, scope, studentTarget(student_id), expect)) return { kind: 'stale_state' }
  }
}

async function checkSave(tx, scope, payload, previous = []) {
  const duplicate = previous.some(item => item.type === 'group.save' && item.payload.group_key === payload.group_key)
  if (duplicate || !await versionMatches(tx, scope, groupTarget(payload.group_key), saveExpects.get(payload))) {
    return { kind: 'stale_state' }
  }
}

export const definitions = [{
  type: 'group.assign_students',
  requiresConnection: false,
  prepare: prepareAssignment,
  describeTargets: describeAssignment,
  project: projectAssignment,
  checkInTransaction: checkAssignment,
}, {
  type: 'group.save',
  requiresConnection: false,
  prepare: prepareSave,
  describeTargets: describeSave,
  project: projectSave,
  checkInTransaction: checkSave,
}]
