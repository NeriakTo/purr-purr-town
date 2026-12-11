import { openFunction } from '../app/functions.js'
import { formatJournalDate } from '../journal/calendar-model.js'
import { JOB_CYCLES } from '../ops/job.definitions.js'
import { RULE_EVENTS } from '../ops/rules.definitions.js'
import { schoolCommentClassFields } from '../ops/settings.definitions.js'
import { jobCategories } from '../settings/settings-data.js'
import { DEFAULT_SUBJECTS } from '../today/today-model.js'
import { signed, studentLabel } from './agent-history-model.js'

const jobTypes = new Set(['job.save', 'job.retire', 'job.set_assignees'])
const ruleTypes = new Set(['rule.save', 'rule.retire'])
const settingLabels = {
  taskTypes: '任務類型', subjects: '科目', semesterPeriods: '學期區間', currentSemester: '當前學期',
  schoolCommentClass: '年級和班序', ruleCategories: '類別管理', shopMeta: '商店資訊',
  currency: '貨幣設定', correctionOverdueGraceDays: '逾期寬限天數', dutyJobId: '值日職務',
}

const findChange = (member, field) => member.changes?.find(change => change.field === field)
const afterOf = (member, field) => findChange(member, field)?.after
const settingLabel = key => Object.hasOwn(settingLabels, key) ? settingLabels[key] : null
const isNew = member => member.changes?.length > 0 && !member.changes.some(change => Object.hasOwn(change, 'before'))
const text = value => value == null || value === '' ? '（空白）' : String(value)
const icon = value => value || '沒有圖示'
const disabled = value => value ? '已停用' : '使用中'
const jobName = job => job ? job.title || '職務' : '未設定'
const date = value => value ? formatJournalDate(value) : '未設定'
const cycle = value => Object.hasOwn(JOB_CYCLES, value) ? JOB_CYCLES[value] : '未設定'
const jobCategory = value => (Object.hasOwn(jobCategories, value) ? jobCategories[value] : value) || '其他'

export const isManagement = member => jobTypes.has(member.type) || ruleTypes.has(member.type) ||
  member.type === 'duty.set' || member.type === 'setting.set'
export const isPayroll = member => member.type === 'payroll.run' || member.type === 'duty.pay'

function currentRule(member, rows) {
  return rows.find(row => row.entity === 'rule' && row.key.rule_id === member.rule?.id)?.value
}

function eventName(member, rows) {
  const rule = currentRule(member, rows)
  const kind = afterOf(member, 'kind') ?? rule?.kind
  const event = afterOf(member, 'event') ?? rule?.event
  return kind === 'event' && Object.hasOwn(RULE_EVENTS, event) ? RULE_EVENTS[event] : null
}

export function managementSubject(member, rows) {
  if (jobTypes.has(member.type)) return member.job?.title
  if (ruleTypes.has(member.type)) {
    const name = member.rule?.name
    if (!name) return null
    const event = eventName(member, rows)
    return [...new Set([name, event].filter(Boolean))].join(' · ')
  }
  if (member.type === 'duty.set' || member.type === 'duty.pay') return member.date && date(member.date)
  if (member.type === 'payroll.run') {
    const names = (member.jobs ?? []).map(job => job.title).filter(Boolean)
    return names.length > 2 ? names.slice(0, 2).join('、') + '等 ' + names.length + ' 項' : names.join('、')
  }
  return null
}

export function managementCorrectionSubject(member, deviceDate) {
  if (member.type === 'duty.set' && member.date && member.date === deviceDate) return '今日值日生'
  if (jobTypes.has(member.type)) return ['職務', member.job?.title].filter(Boolean).join(' ')
  if (ruleTypes.has(member.type)) return ['規則', member.rule?.name].filter(Boolean).join(' ')
  if (member.type === 'setting.set' && member.setting?.key !== 'dutyJobId') return settingLabel(member.setting?.key)
  return null
}

function sameValue(first, second) {
  if (first === second) return true
  if (!first || !second || typeof first !== 'object' || typeof second !== 'object' ||
      Array.isArray(first) !== Array.isArray(second)) return false
  const keys = Object.keys(first)
  return keys.length === Object.keys(second).length &&
    keys.every(key => Object.hasOwn(second, key) && sameValue(first[key], second[key]))
}

const valueRow = (key, label, before, after) => before === after ? [] : [{ key, label, before, after }]

function fieldRows(fields, lookup) {
  return fields.flatMap(([key, label, display = text]) => {
    const change = lookup(key)
    if (!change || sameValue(change.before, change.after)) return []
    return valueRow(key, label, Object.hasOwn(change, 'before') ? display(change.before) : '未設定', display(change.after))
  })
}

const dateFields = [
  ['midterm.start', '期中 起'], ['midterm.end', '期中 迄'], ['final.start', '期末 起'], ['final.end', '期末 迄'],
]
const tierNames = { base: '基礎單位', tier1: '第一層貨幣', tier2: '第二層貨幣' }
const shopFields = [['name', '商店名稱'], ['icon', '圖示', icon]]
const currencyFields = Object.entries(tierNames).flatMap(([tier, label]) => [
  [tier + '.name', label + ' 名稱'],
  ...(tier === 'base' ? [] : [[tier + '.rate', label + ' 1 個等於幾積分']]),
  [tier + '.icon', label + ' 圖示', icon],
])

function settingChanges(member) {
  const key = member.setting?.key
  const change = findChange(member, key)
  if (!change || !settingLabel(key) || sameValue(change.before, change.after)) return []
  const { before, after } = change
  const beforeValue = display => before === undefined ? '未設定' : display(before)
  const fields = definitions => fieldRows(definitions, path => {
    const read = value => path.split('.').reduce((item, part) => item?.[part], value)
    const old = read(before)
    const next = read(after)
    if (old === next) return null
    return { ...(before === undefined ? {} : { before: old }), after: next }
  })
  const extra = (display, remaining) => sameValue(remaining(before), remaining(after)) ?
    [] : valueRow('other', display, '—', '其他內容有改')
  const omit = (value, excluded) => Object.fromEntries(Object.entries(value ?? {}).filter(([part]) => !excluded.includes(part)))

  switch (key) {
    case 'taskTypes': {
      const list = value => value?.join('、') || '未設定'
      const reordered = Array.isArray(before) && Array.isArray(after) &&
        sameValue([...before].sort(), [...after].sort())
      return valueRow(key, settingLabel(key), beforeValue(list), list(after) + (reordered ? '（順序有改）' : ''))
    }
    case 'subjects': {
      const original = before ?? DEFAULT_SUBJECTS
      const list = value => value?.join('、') || '未設定'
      const reordered = Array.isArray(original) && Array.isArray(after) &&
        !sameValue(original, after) && sameValue([...original].sort(), [...after].sort())
      return valueRow(key, settingLabel(key), list(original), list(after) + (reordered ? '（順序有改）' : ''))
    }
    case 'semesterPeriods': {
      const remaining = value => Object.fromEntries(Object.entries(value ?? {}).flatMap(([period, range]) => {
        if (period !== 'midterm' && period !== 'final') return [[period, range]]
        const other = omit(range, ['start', 'end'])
        return Object.keys(other).length ? [[period, other]] : []
      }))
      return [...fields(dateFields.map(([path, label]) => [path, label, date])), ...extra(settingLabel(key), remaining)]
    }
    case 'currentSemester': return fieldRows([['currentSemester', '學期', value => value ?? '未設定']], () => change)
    case 'schoolCommentClass': return fields(Object.entries(schoolCommentClassFields).map(([field, { label }]) => [field, label]))
    case 'ruleCategories': {
      const list = value => value?.map(category => category.name || '未分類').join('、') || '尚無類別'
      const original = beforeValue(list)
      const next = list(after)
      return valueRow(key, settingLabel(key), original, next + (original === next ? '（內容有改）' : ''))
    }
    case 'shopMeta': return [...fields(shopFields), ...extra(settingLabel(key), value => omit(value, ['name', 'icon']))]
    case 'currency': return fields(currencyFields)
    case 'correctionOverdueGraceDays':
      return fieldRows([[key, settingLabel(key), value => value == null ? '未設定' : value + ' 天']], () => change)
    case 'dutyJobId': return fieldRows([[key, settingLabel(key), jobName]], () => change)
    default: return []
  }
}

export function managementChanges(member, rows, currencyNames) {
  if (!member.committed || !member.changes?.length) return []
  const points = amount => signed(amount) + ' ' + currencyNames.point
  const salary = amount => amount + ' ' + currencyNames.point
  const names = fallback => people => people?.map(studentLabel).join('、') || fallback
  const fields = definitions => fieldRows(definitions, field => findChange(member, field))
  const lifecycle = ['disabled', '狀態', disabled]
  switch (member.type) {
    case 'job.save':
      if (isNew(member)) {
        return valueRow('job', '職務', '尚未建立',
          [afterOf(member, 'title') || jobName(member.job), salary(afterOf(member, 'salary')), cycle(afterOf(member, 'cycle'))].join(' · '))
      }
      return fields([['title', '職稱'], ['salary', '薪資', salary], ['cycle', '週期', cycle],
        ['category', '分類', jobCategory], ['icon', '圖示', icon], lifecycle])
    case 'job.retire': return fields([lifecycle, ['duty_job', '值日職務', jobName]])
    case 'job.set_assignees': return fields([['assignees', '指派村民', names('未指派')]])
    case 'duty.set': return fields([['roster', '值日生', names('未設定')]])
    case 'rule.save':
      if (isNew(member)) {
        const name = afterOf(member, 'name') || member.rule?.name || '規則'
        const event = eventName(member, rows)
        return valueRow('rule', '規則', '尚未建立',
          (event && event !== name ? name + '（' + event + '）' : name) + ' · ' + points(afterOf(member, 'amount')))
      }
      return fields([['name', '規則名稱'], ['amount', '金額', points],
        ['category', '分類', value => value || '未分類'], ['icon', '圖示', icon], lifecycle])
    case 'rule.retire': return fields([lifecycle])
    case 'setting.set': return settingChanges(member)
    default: return []
  }
}

const settingTabs = {
  taskTypes: 'general', subjects: 'general', semesterPeriods: 'general', schoolCommentClass: 'general',
  ruleCategories: 'rules', shopMeta: 'shop', currency: 'currency',
  correctionOverdueGraceDays: 'automation', currentSemester: 'comments',
}

function managementDestination(member, rows, changes) {
  const includes = field => changes.some(change => change.key === field)
  if (jobTypes.has(member.type)) {
    const id = member.job?.id
    if (!rows.some(row => row.entity === 'job' && row.key.job_id === id && row.value)) {
      return { error: '暫時找不到這個職務。' }
    }
    const field = member.type === 'job.retire' ? 'disabled' : member.type === 'job.set_assignees' ? 'assignees' :
      isNew(member) ? 'title' : ['title', 'category', 'salary', 'cycle', 'icon', 'disabled'].find(includes)
    return { tab: 'jobs', destination: { id, field } }
  }
  if (ruleTypes.has(member.type)) {
    const rule = currentRule(member, rows)
    if (!rule) return { error: '暫時找不到這條規則。' }
    const id = member.rule.id
    if (rule.kind === 'event') return { tab: 'automation', destination: { id, event: rule.event, field: 'event' } }
    const field = member.type === 'rule.retire' ? 'disabled' : isNew(member) ? 'name' :
      ['name', 'amount', 'category', 'disabled'].find(includes)
    return { tab: 'rules', destination: { id, field } }
  }
  const key = member.setting?.key
  if (!Object.hasOwn(settingTabs, key)) return {}
  const field = {
    taskTypes: 'newType',
    subjects: 'newSubject',
    semesterPeriods: dateFields.map(([path]) => path).find(includes),
    schoolCommentClass: ['grade', 'classNum'].find(includes) ?? 'grade',
    ruleCategories: 'addCategory',
    shopMeta: includes('icon') && !includes('name') && !includes('other') ? 'icon' : 'name',
    currency: changes[0]?.key ?? 'base.name',
    correctionOverdueGraceDays: 'grace',
    currentSemester: 'semester',
  }[key]
  return { tab: settingTabs[key], destination: { key, field } }
}

export const managementOriginalText = changes => changes.length ?
  '小野修改前：' + changes.map(({ label, before }) => label + ' ' + before).join('、') : ''

export function openManagementCorrection(member, rows, currencyNames, returnFocus, backLabel) {
  const changes = managementChanges(member, rows, currencyNames)
  const { tab, destination, error } = managementDestination(member, rows, changes)
  if (error || !destination) return error
  const created = (member.type === 'job.save' || member.type === 'rule.save') && isNew(member)
  const originalText = created ? '' : managementOriginalText(changes)
  const classField = destination.key === 'schoolCommentClass' ? destination.field : undefined
  void openFunction('settings', {
    returnFocus, backLabel, tab, classField, destination: { ...destination, originalText },
    ...(classField && { originalText }),
  })
}
