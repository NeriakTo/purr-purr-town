import { createOperationBatch } from '../ops/index.js'
import { PRODUCT_UNITS } from '../ops/product-settings.definitions.js'
import {
  newSettingKeys, schoolCommentClassFields, schoolCommentClassKey, validNewSetting, validSchoolCommentNumber,
} from '../ops/settings.definitions.js'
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
  const retained = new Map([...draft].filter(([key, { base }]) => sameBasis(base, snapshot.byAddress.get(key))))
  const activeEvents = new Map()
  for (const [key, { value }] of snapshot.byAddress) {
    if (key.startsWith('rule:') && value?.kind === 'event' && !value.disabled && !retained.get(key)?.value.disabled) {
      activeEvents.set(value.event, key)
    }
  }
  for (const [key, { value }] of retained) {
    if (!key.startsWith('rule:') || value.kind !== 'event' || value.disabled) continue
    const existing = activeEvents.get(value.event)
    if (existing && existing !== key) retained.delete(key)
    else activeEvents.set(value.event, key)
  }
  return retained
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

function numberValue(value) {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim()) return Number(value)
  return NaN
}

function hasText(value) {
  if (typeof value !== 'string' || !value.trim()) return false
  try {
    requireText(value, 'name', 1, Infinity)
    return true
  } catch {
    return false
  }
}

function settingChange(key, raw) {
  let value = raw
  if (key === schoolCommentClassKey) {
    value = {}
    for (const [field, { label, max }] of Object.entries(schoolCommentClassFields)) {
      const input = raw[field]
      const amount = input === '' ? null : typeof input === 'string' && !/[^0-9]/.test(input) ? Number(input) : input
      if (!validSchoolCommentNumber(field, amount)) return label + '須為 1 到 ' + max + ' 的整數'
      value[field] = amount
    }
  }
  if (key === 'shopMeta' && !hasText(raw.name)) return '請輸入名稱'
  if (key === 'currency') {
    if ([raw.base, raw.tier1, raw.tier2].some(tier => !hasText(tier.name))) return '請輸入名稱'
    value = { ...raw, tier1: { ...raw.tier1, rate: numberValue(raw.tier1.rate) },
      tier2: { ...raw.tier2, rate: numberValue(raw.tier2.rate) } }
  }
  if (key === 'agentLimits') value = Object.fromEntries(Object.entries(raw).map(([field, amount]) => [field, numberValue(amount)]))
  if (key === 'correctionOverdueGraceDays') value = numberValue(raw)
  if (key === 'currentSemester') value = raw?.trim() || null
  if (!validNewSetting(key, value)) {
    const limitError = '匯率與語音助手（小野）自動操作上限須為 1 到 100000 的整數'
    return {
      currency: limitError, agentLimits: limitError, correctionOverdueGraceDays: '逾期寬限天數須為 0 到 365 的整數',
      currentSemester: '學期請輸入學年-學期，學期為 1 或 2',
    }[key] ?? '請輸入名稱'
  }
  return { type: 'setting.set', input: { key, value } }
}

function entityChanges(key, previous, value) {
  const colon = key.indexOf(':')
  const entity = key.slice(0, colon)
  const id = { [entity + '_id']: key.slice(colon + 1) }
  if (value.disabled) return previous && !previous.disabled ? [{ type: entity + '.retire', input: id }] : []
  if (!hasText(value.name)) return previous && entity === 'product'
    ? '請先修正這項商品的名稱、價格或庫存' : '請輸入名稱'
  const name = value.name === previous?.name ? value.name : value.name.trim()
  if ([...name].length > 100) return '規則名稱與商品名稱各限 100 字'
  let fields
  if (entity === 'rule') {
    const { kind, event, icon = null, category = null, polarity } = value
    const amount = numberValue(value.amount)
    if (!Number.isInteger(amount) || Math.abs(amount) > 100000 || (polarity && amount * polarity < 0)) {
      return '金額須為絕對值不超過 100000 的整數'
    }
    fields = { name, amount, kind, icon, category, ...(kind === 'event' && { event }) }
  } else {
    const { icon = null, price_unit, description = null } = value
    const price = numberValue(value.price)
    const stock = numberValue(value.stock)
    const initial_stock = previous ? numberValue(value.initial_stock) : stock
    if ([price, stock, initial_stock].some(amount => !Number.isInteger(amount) || amount < 0 || amount > 100000)) {
      return '價格、庫存與初始庫存須為 0 到 100000 的整數'
    }
    if (!PRODUCT_UNITS.includes(price_unit)) return '請先修正這項商品的名稱、價格或庫存'
    fields = { name, icon, price_unit, price, stock, initial_stock, description }
  }
  if (previous && !previous.disabled && Object.entries(fields).every(([field, value]) => previous[field] === value)) return []
  return [{ type: entity + '.save', input: { ...id, ...fields } }]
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
    } else if (key === 'taskTypes' || key === 'subjects' || key === 'semesterPeriods') {
      if (key === 'taskTypes' && !value.length) return { problem: '至少保留一個任務類型' }
      if (key === 'subjects' && !value.length) return { problem: '至少保留一個科目' }
      if (key === 'subjects' && value.length > 50) return { problem: '科目最多 50 個' }
      if (key === 'semesterPeriods' && ['midterm', 'final'].some(period => {
        const { start, end } = value[period] ?? {}
        return start && end && start > end
      })) return { problem: '起日不能晚於迄日' }
      changes = [{ type: 'setting.set', input: { key, value } }]
    } else if (newSettingKeys.includes(key)) {
      const result = settingChange(key, value)
      if (typeof result === 'string') return { problem: result }
      changes = equal(base.value, result.input.value) ? [] : [result]
    } else if (key.startsWith('rule:') || key.startsWith('product:')) {
      changes = entityChanges(key, base.value, value)
      if (typeof changes === 'string') return { problem: changes }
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
      const { predicted, pendingStock } = await readSettingsInTransaction(tx, scope, created.map(op => op.op_id))
      if (items.some(({ type, input }) => type === 'product.save' && pendingStock.has(input.product_id))) {
        throw new StorageError('SETTINGS_STOCK_PENDING', '庫存有待送的異動')
      }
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
      const activeEvents = new Map([...predicted.byAddress].flatMap(([key, { value }]) =>
        key.startsWith('rule:') && value?.kind === 'event' && !value.disabled ? [[value.event, key.slice(5)]] : []))
      for (const { type, input } of items) {
        if (type === 'rule.retire') {
          const previous = predicted.byAddress.get('rule:' + input.rule_id)?.value
          if (previous?.event && activeEvents.get(previous.event) === input.rule_id) activeEvents.delete(previous.event)
        } else if (type === 'rule.save' && input.kind === 'event') {
          const other = activeEvents.get(input.event)
          if (other && other !== input.rule_id) throw new StorageError('SETTINGS_STALE', '設定已更新')
          activeEvents.set(input.event, input.rule_id)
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
          || data.confirmed.incompleteDuty || [...data.confirmed.byAddress].some(([key, row]) =>
            row.incomplete && (key === 'class' || key === 'taskTypes' || key === 'semesterPeriods' || key.startsWith('job:')))) {
        throw new StorageError('PAYROLL_STALE', '發薪資料有更新')
      }
      checkActive(isActive)
    },
  })
}
