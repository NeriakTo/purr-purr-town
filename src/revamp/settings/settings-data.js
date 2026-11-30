import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { projectors } from '../ops/index.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, requestResult, runStorageTransaction,
} from '../storage/queue-storage.js'
import { taskTypesOf } from '../today/today-model.js'

export const jobCategories = { cadre: '幹部', cleaning: '打掃', other: '其他' }
export const jobCategoryKeys = { 幹部: 'cadre', 打掃: 'cleaning', 其他: 'other' }
export const jobAddress = id => 'job:' + id
export const generalKeys = ['class', 'taskTypes', 'semesterPeriods']
export const settingStores = ['localLogin', 'confirmedRows', 'queuedOps', 'classState', 'derivedState', 'needsAttention']
export const isSettingsOperation = operation => operation.type === 'class.update_info'
  || operation.type.startsWith('job.') || operation.type === 'payroll.run'
  || (operation.type === 'setting.set' && generalKeys.slice(1).includes(operation.payload.key))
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
    ['semesterPeriods', entry(settings.get('semesterPeriods'), settings.get('semesterPeriods')?.value?.value ?? {})],
  ])
  const students = new Map(rows.filter(row => row.entity === 'student' && row.value && !row.incomplete)
    .sort((a, b) => (a.value.seat_number ?? Infinity) - (b.value.seat_number ?? Infinity)
      || a.key.student_id.localeCompare(b.key.student_id))
    .map(row => [row.key.student_id, { ...row.value, id: row.key.student_id }]))
  for (const row of rows) {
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

export async function readSettingsInTransaction(tx, scope, omit = []) {
  const [rows, queue, state, derived] = await Promise.all([
    listConfirmedRowsInTransaction(tx, scope),
    listOperationsInTransaction(tx, scope),
    getClassStateInTransaction(tx, scope),
    requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId])),
  ])
  const operations = queue.filter(operation => !omit.includes(operation.op_id))
  const confirmed = settingsSnapshot(rows)
  const predicted = settingsSnapshot(projectRows(rows, operations, projectors).rows)
  const fresh = derived && derived.class_seq >= state.appliedSeq && derived.class_seq >= state.seenSeq
  return {
    confirmed, predicted, notCreated: state.notCreated, operations,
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
