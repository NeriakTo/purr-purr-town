import { classWritePolicy } from '../data/class-write-policy.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { projectors } from '../ops/index.js'
import { AGENT_LIMIT_DEFAULTS, newSettingKeys, schoolCommentClassKey, validNewSetting } from '../ops/settings.definitions.js'
import { canExportClass, waitsForClassConfirmation } from '../read/backup-availability.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, requestResult, runStorageTransaction,
} from '../storage/queue-storage.js'
import { subjectsOf, taskTypesOf } from '../today/today-model.js'

export const jobCategories = { cadre: '幹部', cleaning: '打掃', other: '其他' }
export const jobCategoryKeys = { 幹部: 'cadre', 打掃: 'cleaning', 其他: 'other' }
export const jobAddress = id => 'job:' + id
export const generalKeys = ['class', 'taskTypes', 'subjects', 'semesterPeriods']
export const ruleAddress = id => 'rule:' + id
export const productAddress = id => 'product:' + id
const prefixes = { rule: ruleAddress, product: productAddress }
const defaults = {
  ruleCategories: [],
  shopMeta: { name: '', icon: null },
  // 同班級建立時的 currency 預設值。
  currency: {
    base: { name: '積分', icon: '💎' },
    tier1: { name: '小魚乾', rate: 100, icon: '🐟' },
    tier2: { name: '貓餅乾', rate: 1000, icon: '🍪' },
  },
  agentLimits: AGENT_LIMIT_DEFAULTS,
  correctionOverdueGraceDays: 1,
  currentSemester: null,
}

function settingValue(key, value) {
  if (key === 'currentSemester') return value ?? null
  if (key === schoolCommentClassKey) {
    const valid = validNewSetting(key, value)
    return { grade: valid ? value.grade : null, classNum: valid ? value.classNum : null }
  }
  if (key === 'ruleCategories') return Array.isArray(value) ? value : defaults.ruleCategories
  if (key === 'currency') return {
    ...value,
    base: { ...defaults.currency.base, ...value?.base },
    tier1: { ...defaults.currency.tier1, ...value?.tier1 },
    tier2: { ...defaults.currency.tier2, ...value?.tier2 },
  }
  if (key === 'shopMeta' || key === 'agentLimits') return { ...defaults[key], ...value }
  return value ?? defaults[key]
}

export const settingStores = ['localLogin', 'confirmedRows', 'queuedOps', 'classState', 'derivedState', 'needsAttention', 'queuedTargets']
export const isSettingsOperation = operation => operation.type === 'class.update_info'
  || operation.type.startsWith('job.') || operation.type === 'payroll.run'
  || Object.hasOwn(prefixes, operation.type.split('.')[0])
  || (operation.type === 'setting.set' && [...generalKeys.slice(1), ...newSettingKeys].includes(operation.payload.key))

export function settingsAddress({ type, payload }) {
  if (type === 'class.update_info') return 'class'
  if (type === 'setting.set') return payload.key
  if (type.startsWith('product.')) return productAddress(payload.product_id)
  if (type.startsWith('rule.')) return ruleAddress(payload.rule_id)
  return jobAddress(payload.job_id)
}
const isPayrollInput = op => op.type.startsWith('job.')
  || op.type.startsWith('student.') || op.type === 'class.create' || op.type === 'op.undo'
  || (op.type === 'setting.set' && op.payload.key === 'dutyJobId')

function entry(row, value) {
  const pending = row?.pendingOperations?.at(-1)?.op_id
  return {
    value, expect: pending ? { after_op: pending } : { rev: row?.rev ?? 0 },
    lastOp: row?.last_op_id, incomplete: Boolean(row?.incomplete),
  }
}

export function settingsSnapshot(rows) {
  const classRow = rows.find(row => row.entity === 'class' && row.value)
  const info = classRow?.value
  const settings = new Map(rows.filter(row => row.entity === 'setting').map(row => [row.key.key, row]))
  const byAddress = new Map([
    ['class', entry(classRow, info && {
      name: info.name ?? '', alias: info.alias ?? '', teacher_name: info.teacher_name ?? '', school_year: info.school_year,
    })],
    ['taskTypes', entry(settings.get('taskTypes'), taskTypesOf(rows))],
    ['subjects', entry(settings.get('subjects'), subjectsOf(rows))],
    ['semesterPeriods', entry(settings.get('semesterPeriods'), settings.get('semesterPeriods')?.value?.value ?? {})],
  ])
  for (const key of newSettingKeys) {
    const row = settings.get(key)
    byAddress.set(key, entry(row, settingValue(key, row?.value?.value)))
  }
  const students = new Map(rows.filter(row => row.entity === 'student' && row.value && !row.incomplete)
    .sort((a, b) => (a.value.seat_number ?? Infinity) - (b.value.seat_number ?? Infinity)
      || a.key.student_id.localeCompare(b.key.student_id))
    .map(row => [row.key.student_id, { ...row.value, id: row.key.student_id }]))
  for (const row of rows) {
    if (Object.hasOwn(prefixes, row.entity) && (row.value || row.incomplete)) {
      byAddress.set(prefixes[row.entity](row.key[row.entity + '_id']), entry(row, row.value))
    }
    if (row.entity !== 'job' || !row.value) continue
    const id = row.key.job_id
    const { title = '', salary = 0, icon = null, category = null, cycle, disabled = false, assignee_ids = [] } = row.value
    byAddress.set(jobAddress(id), entry(row, { id, title, salary, icon, category, cycle, disabled, assignee_ids }))
  }
  return {
    byAddress, students, dutyId: settings.get('dutyJobId')?.value?.value ?? null,
    cutoverDate: info?.cutover_date, incompleteDuty: Boolean(settings.get('dutyJobId')?.incomplete),
  }
}

export const settingsJobs = snapshot => [...snapshot.byAddress]
  .filter(([key]) => key.startsWith('job:')).map(([, entry]) => entry.value)

export function confirmedSchoolCommentClass(snapshot) {
  const entry = snapshot?.byAddress.get(schoolCommentClassKey)
  if (!entry || entry.incomplete || !entry.expect.rev || entry.value.grade === null || entry.value.classNum === null) return null
  return entry.value
}

export async function readSettingsInTransaction(tx, scope, omit = []) {
  const productPrefix = [scope.accountId, scope.classId, 'product']
  const productRange = IDBKeyRange.bound(productPrefix, [...productPrefix, []], false, true)
  const [rows, queue, state, derived, productTargets] = await Promise.all([
    listConfirmedRowsInTransaction(tx, scope),
    listOperationsInTransaction(tx, scope),
    getClassStateInTransaction(tx, scope),
    requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId])),
    requestResult(tx.objectStore('queuedTargets').getAll(productRange)),
  ])
  const operations = queue.filter(operation => !omit.includes(operation.op_id))
  const pendingStock = new Set(operations.filter(op => op.type === 'shop.purchase').map(op => op.payload.product_id))
  const undos = new Set(operations.filter(op => op.type === 'op.undo').map(op => op.op_id))
  for (const { op_id, entityKey } of productTargets) {
    if (undos.has(op_id)) pendingStock.add(JSON.parse(entityKey).product_id)
  }
  const confirmed = settingsSnapshot(rows)
  const info = confirmed.byAddress.get('class')?.value ?? state.classSummary
  const backupName = [info?.alias, info?.name].find(value => typeof value === 'string' && value.trim())
  const projected = withLocalClassCreation(operations, state)
  const predicted = settingsSnapshot(projectRows(rows, projected, projectors).rows)
  const fresh = derived && derived.class_seq >= state.appliedSeq && derived.class_seq >= state.seenSeq
  return {
    confirmed, predicted, notCreated: state.notCreated, operations, pendingStock,
    writeReason: classWritePolicy(state, rows.find(row => row.entity === 'class'), operations).reason,
    backup: {
      available: canExportClass(state), awaitsConfirmation: waitsForClassConfirmation(state),
      lastExportAt: state.last_export_at, name: backupName?.trim() || scope.classId,
    },
    payroll: fresh ? derived.payroll : [],
    pendingJobs: operations.some(isPayrollInput),
    pendingSettings: operations.some(isSettingsOperation),
  }
}

export function readSettings(db, scope) {
  return runStorageTransaction(db, settingStores, 'readonly', async tx => {
    if ((await getLocalLoginInTransaction(tx))?.accountId !== scope.accountId) return undefined
    const [data, attention] = await Promise.all([
      readSettingsInTransaction(tx, scope),
      listNeedsAttentionInTransaction(tx, scope),
    ])
    return { ...data, rejected: attention.filter(record => isSettingsOperation(record.operation)) }
  })
}
