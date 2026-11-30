import { createOperationBatch } from '../ops/index.js'
import { requireText } from '../ops/validation.js'
import { taipeiDate } from '../passport/passbook-model.js'
import { StorageError } from '../storage/queue-storage.js'
import { buildPayrollPreview, canAssign } from './payroll-preview.js'
import { readSettingsInTransaction, settingsJobs } from './settings-data.js'

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const sameIdList = (a, b) => a.length === b.length && b.every(id => a.includes(id))
const newBasis = { expect: { rev: 0 } }

export function changeDraft(draft, key, latest, change) {
  const base = draft.get(key)?.base ?? latest ?? newBasis
  const previous = draft.get(key)?.value ?? base.value
  if (base.incomplete) return draft
  const value = change(previous)
  const next = new Map(draft)
  if (equal(value, base.value)) next.delete(key)
  else next.set(key, { base, value })
  return next
}

function sameBasis(base, latest = newBasis) {
  if (latest.incomplete) return false
  if (base.expect.after_op) return base.expect.after_op === (latest.expect.after_op ?? latest.lastOp)
  return latest.expect.rev === base.expect.rev
}

export function rebaseDraft(draft, snapshot) {
  return new Map([...draft].filter(([key, { base }]) => sameBasis(base, snapshot.byAddress.get(key))))
}

function classChange(value, classId, previousName) {
  const { name, alias, teacher_name, school_year } = value
  if (!name.trim()) return '班名不能空白'
  try {
    requireText(name, 'name', 1, 100)
  } catch {
    return '村莊名稱須為 1 到 100 字'
  }
  try {
    requireText(alias, 'alias', 0, 100)
    requireText(teacher_name, 'teacher_name', 0, 100)
  } catch {
    return '村莊別名與村長姓名各限 100 字'
  }
  return { type: 'class.update_info', input: { class_id: classId, name: name === previousName ? name : name.trim(), alias, teacher_name, school_year } }
}

function jobChanges(previous, value) {
  const { id: job_id, disabled, assignee_ids, title, salary, cycle, icon, category } = value
  if (disabled) {
    return previous && !previous.disabled ? [{ type: 'job.retire', input: { job_id } }] : []
  }
  try {
    requireText(title.trim(), 'title', 1, 100)
  } catch {
    return '職稱須為 1 到 100 字'
  }
  const amount = Number(salary)
  if (salary === '' || !Number.isInteger(amount) || amount < 0 || amount > 100000) {
    return '薪資須為 0 到 100000 的整數'
  }
  const job = { title: title === previous?.title ? title : title.trim(), salary: amount, cycle, icon, category }
  const items = []
  if (!previous || previous.disabled || Object.keys(job).some(key => job[key] !== previous[key])) {
    items.push({ type: 'job.save', input: { job_id, ...job } })
  }
  if (!sameIdList(previous?.assignee_ids ?? [], assignee_ids)) {
    items.push({ type: 'job.set_assignees', input: { job_id, student_ids: assignee_ids } })
  }
  return items
}

export function draftOperations(draft, classId) {
  const items = []
  const touched = new Map()
  for (const [key, { base, value }] of draft) {
    let changes
    if (key === 'class') {
      const result = classChange(value, classId, base.value?.name)
      if (typeof result === 'string') return { problem: result }
      if (base.value && Object.keys(base.value).every(field => base.value[field] === result.input[field])) continue
      changes = [result]
    } else if (key === 'taskTypes' || key === 'semesterPeriods') {
      if (key === 'taskTypes' && !value.length) return { problem: '至少保留一個任務類型' }
      if (key === 'semesterPeriods' && ['midterm', 'final'].some(period => {
        const { start, end } = value[period] ?? {}
        return start && end && start > end
      })) return { problem: '起日不能晚於迄日' }
      changes = [{ type: 'setting.set', input: { key, value } }]
    } else {
      changes = jobChanges(base.value, value)
      if (typeof changes === 'string') return { problem: changes }
    }
    if (!changes.length) continue
    touched.set(key, { base, value })
    items.push(...changes)
  }
  return { items, touched }
}

function checkActive(isActive) {
  if (!isActive()) throw new StorageError('SETTINGS_INACTIVE', '原設定視窗已關閉')
}

const options = { randomUUID: () => crypto.randomUUID(), now: Date.now, extraStores: ['derivedState'] }

export function writeSettings(db, scope, { items, touched }, isActive) {
  return createOperationBatch(db, scope, items, {
    ...options,
    async afterCreateInTransaction(tx, _, created) {
      const { predicted } = await readSettingsInTransaction(tx, scope, created.map(op => op.op_id))
      if (rebaseDraft(touched, predicted).size !== touched.size) {
        throw new StorageError('SETTINGS_STALE', '設定已更新')
      }
      for (const [key, { value, base }] of touched) {
        if (!key.startsWith('job:') || value.disabled) continue
        const additions = value.assignee_ids.filter(id => !base.value?.assignee_ids.includes(id))
        if (additions.length && (value.id === predicted.dutyId || additions.some(id => !canAssign(predicted.students.get(id))))) {
          throw new StorageError('SETTINGS_ROSTER_STALE', '可指派名單已更新')
        }
      }
      checkActive(isActive)
    },
  })
}

export function payrollSource(data) {
  return {
    jobs: settingsJobs(data.confirmed), students: data.confirmed.students,
    payroll: data.payroll, dutyId: data.confirmed.dutyId, cutoverDate: data.confirmed.cutoverDate,
  }
}

export function writePayroll(db, scope, { cycles, includeLegacy, excluded, today, preview }, isActive) {
  const inputs = [{
    type: 'payroll.run',
    input: { job_ids: preview.payable.map(row => row.id), pay_date: today, include_legacy_periods: includeLegacy },
  }]
  return createOperationBatch(db, scope, inputs, {
    ...options,
    async afterCreateInTransaction(tx, _, created) {
      const data = await readSettingsInTransaction(tx, scope, created.map(op => op.op_id))
      if (data.pendingJobs) throw new StorageError('PAYROLL_JOB_PENDING', '職務設定待送')
      const source = payrollSource(data)
      const current = buildPayrollPreview({ ...source, today: taipeiDate(Date.now()), cycles, includeLegacy, excluded })
      if (today !== taipeiDate(Date.now()) || !current.ready || !equal(current, preview)
          || data.confirmed.incompleteDuty || [...data.confirmed.byAddress.values()].some(row => row.incomplete)) {
        throw new StorageError('PAYROLL_STALE', '發薪資料有更新')
      }
      checkActive(isActive)
    },
  })
}
