import {
  CLASS_DATA_STORES, getClassStateInTransaction, requireUnusedClassInTransaction, saveClassStateInTransaction,
} from '../storage/queue-storage.js'
import { noTargets } from './registry.js'
import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

const DEFAULT_SETTING_KEYS = ['currency', 'ruleCategories', 'shopMeta', 'taskTypes']
const EVENT_RULE_CODES = ['submission.late', 'submission.missing', 'daily_quest.complete']
const DEFAULT_RESOURCE_CODES = [
  ['rule', ['rule_missing_hw', 'rule_good_speak', 'rule_attendance']],
  ['job', ['job_class_leader', 'job_health_leader', 'job_line_leader']],
  ['product', [
    'prod_homework_off', 'prod_nap_free', 'prod_nap_read', 'prod_nap_game', 'prod_nap_camp', 'prod_nap_tablet',
  ]],
]
// 與後端 class_default_id 使用同一個 UUID v5 命名空間。
const OPERATION_UUID_NAMESPACE = Uint8Array.from(
  '7d0f4c539a1e4b7a8f352c6e1b90a4d8'.match(/../g), hex => Number.parseInt(hex, 16),
)

async function defaultResourceTarget(classId, entity, code) {
  const name = new TextEncoder().encode(`class.create:${classId}:${entity}:${code}`)
  const input = new Uint8Array(OPERATION_UUID_NAMESPACE.length + name.length)
  input.set(OPERATION_UUID_NAMESPACE)
  input.set(name, OPERATION_UUID_NAMESPACE.length)
  const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', input))
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
  const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  return { entity, key: { [entity + '_id']: id } }
}

async function describeClassResources({ class_id, student_ids, inherit_from_class_id }) {
  const resourceCodes = [['rule', EVENT_RULE_CODES]]
  // 繼承資源的鍵取決於後端受理時的來源班內容。
  if (inherit_from_class_id == null) resourceCodes.push(...DEFAULT_RESOURCE_CODES)
  const resources = await Promise.all(resourceCodes.flatMap(([entity, codes]) =>
    codes.map(code => defaultResourceTarget(class_id, entity, code)),
  ))
  return {
    targets: [
      { entity: 'class', key: { class_id } },
      ...student_ids.map(student_id => ({ entity: 'student', key: { student_id } })),
      { entity: 'seating', key: { class_id } },
      ...DEFAULT_SETTING_KEYS.map(key => ({ entity: 'setting', key: { key } })),
      ...resources,
    ],
  }
}

function describeClass({ payload }) {
  // 建班輸入在產生班級與學生鍵後才是可送出的操作。
  if (typeof payload?.class_id !== 'string' || !Array.isArray(payload.student_ids)) return noTargets()
  return describeClassResources(payload)
}

function prepareClass(input, { randomUUID }) {
  const { school_year, name, teacher_name, alias, student_count, inherit_from_class_id } = input
  requireText(name, 'name', 1, 100)
  if (!name.trim()) throw new InvalidOperationInput('name', '班名不能空白')
  requireText(teacher_name, 'teacher_name', 0, 100)
  requireText(alias, 'alias', 0, 100)
  requireText(school_year, 'school_year', 1, 20)
  if (!Number.isInteger(student_count) || student_count < 0 || student_count > 100) {
    throw new InvalidOperationInput('student_count', '學生人數須為 0 到 100 的整數')
  }
  if (inherit_from_class_id != null) requireId(inherit_from_class_id, 'inherit_from_class_id')

  const class_id = newEntityId(randomUUID, 'class_id')
  const student_ids = Array.from({ length: student_count }, () => newEntityId(randomUUID, 'student_ids'))
  if (new Set([class_id, ...student_ids]).size !== student_count + 1) {
    throw new InvalidOperationInput('student_ids', '產生的班級及學生編號須各自不同')
  }
  const payload = { class_id, school_year, name, teacher_name, alias, student_count, student_ids }
  if (inherit_from_class_id != null) payload.inherit_from_class_id = inherit_from_class_id
  return { classId: class_id, payload }
}

function projectClass({ payload }, readValue) {
  const { class_id, name, alias, teacher_name, school_year, student_ids } = payload
  const classKey = { class_id }
  const rows = []
  if (!readValue('class', classKey)) {
    rows.push({
      entity: 'class', key: classKey,
      value: { name, alias, teacher_name, school_year, status: 'active', cutover_date: null },
    })
  }
  for (const [index, student_id] of student_ids.entries()) {
    const key = { student_id }
    if (!readValue('student', key)) {
      rows.push({
        entity: 'student', key,
        value: {
          seat_number: index + 1, name: (index + 1) + '號村民', group_key: null,
          enrollment_status: 'enrolled', avatar: null, exempt_rules: [], exempt_subjects: [],
        },
      })
    }
    if (!readValue('account', key)) {
      rows.push({ entity: 'account', key, value: { balance: 0, total_earned: 0 } })
    }
  }
  return rows
}

export const definitions = [{
  type: 'class.create',
  assignsClassId: true,
  prepare: prepareClass,
  project: projectClass,
  describeTargets: describeClass,
  requiresConnection: false,
  createStores: CLASS_DATA_STORES,
  async checkInTransaction(tx, scope, payload, _prior, { validateClassSource }) {
    await requireUnusedClassInTransaction(tx, scope)
    if (!validateClassSource || payload.inherit_from_class_id == null) return
    const source = await getClassStateInTransaction(tx, { accountId: scope.accountId, classId: payload.inherit_from_class_id })
    if (!canInheritClass(source)) return { kind: 'source_unavailable' }
  },
  afterSaveInTransaction: (tx, scope, operation, { offline = false }) =>
    saveClassStateInTransaction(tx, scope, {
      createOpId: operation.op_id,
      classCreation: { payload: operation.payload, offline },
    }),
}]

export function canInheritClass(state) {
  return state.listedOnServer === true && !state.accessDenied && !state.notCreated && state.classSummary
}
