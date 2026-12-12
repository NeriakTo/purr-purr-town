import { useState, useSyncExternalStore } from 'react'
import { behaviorGroups, recordFields } from '../comments/comment-assessment-fields.js'
import { formatJournalDate } from '../journal/calendar-model.js'
import { STATUS } from '../passport/passport-model.js'
import { settingsSnapshot } from '../settings/settings-data.js'
import { TASK_EDIT_LABELS } from '../today/edit-task.js'

const zone = 'Asia/Taipei'
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone })
const shortDay = new Intl.DateTimeFormat('zh-TW', { timeZone: zone, month: 'numeric', day: 'numeric' })
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' })
const today = () => day.format(Date.now())
const subscribe = notify => {
  let timer
  function schedule() {
    timer = setTimeout(() => {
      notify()
      schedule()
    }, 60_000 - Date.now() % 60_000)
  }
  schedule()
  return () => clearTimeout(timer)
}

export function useAgentHistoryDate() {
  const current = useSyncExternalStore(subscribe, today, today)
  const [selected, setDate] = useState(current)
  const midnight = Date.parse(current + 'T00:00:00+08:00')
  const options = Array.from({ length: 7 }, (_, offset) => {
    const date = day.format(midnight - offset * 86_400_000)
    const prefix = ['今天 · ', '昨天 · '][offset] ?? ''
    return { date, label: prefix + formatJournalDate(date) }
  })
  const inRange = options.some(option => option.date === selected)
  if (!inRange) setDate(current)
  return { date: inRange ? selected : current, current, options, setDate }
}

const undoTypes = new Set(['op.undo', 'batch.undo'])
const commentTypes = new Set(['comment.save', 'comment.set_lock', 'comment_assessment.save'])
export const agentHistorySummaryTypes = new Set([
  'submission.set_status', 'points.adjust', 'points.apply_rule', ...undoTypes,
  'task.create', 'task.update', 'task.void', 'task.restore', 'correction.require',
  'correction.mark_returned', 'correction.confirm', 'correction.redo', 'correction.cancel', 'correction.set_due',
  'tx.correct', 'shop.purchase', 'inventory.use', 'product.save', 'product.retire',
  'class.update_info', 'class.set_status', 'student.add', 'student.update_profile', 'student.set_enrollment',
  'student.set_exempt_rules', 'student.set_exempt_subjects', 'group.assign_students', 'group.save', 'announcement.save',
  'announcement.remove', 'seating.save',
  'payroll.run', 'duty.set', 'duty.pay', 'job.save', 'job.retire', 'job.set_assignees',
  'rule.save', 'rule.retire', 'setting.set',
  ...commentTypes,
])
export const isCheckIn = member => member.type === 'submission.set_status'
export const signed = amount => amount > 0 ? '+' + amount : String(amount)
const taskActions = {
  'task.create': '新增作業',
  'task.update': '改作業資料',
  'task.void': '作廢作業',
  'task.restore': '恢復作業',
}
const correctionActions = {
  'correction.require': '要求訂正',
  'correction.mark_returned': '標記已交回訂正',
  'correction.confirm': '確認訂正',
  'correction.redo': '退回重訂',
  'correction.cancel': '取消訂正',
  'correction.set_due': '改訂正期限',
}
const ledgerActions = {
  'tx.correct': '更正點數',
  'shop.purchase': '購買商品',
  'inventory.use': '使用道具',
}
const teacherUndoActions = {
  'payroll.run': '發放薪資',
  'duty.pay': '發放值日薪資',
  'confirmation.confirm': '確認學生點收',
}
const productActions = {
  'product.save': '新增商品',
  'product.retire': '停用商品',
}
const productLabels = ['新增商品', '改商品', '停用商品']
const taskLabels = Object.values(taskActions)
export const isProduct = member => Object.hasOwn(productActions, member.type)
const isLedger = member => Object.hasOwn(ledgerActions, member.type)
export const isCorrection = member => Object.hasOwn(correctionActions, member.type)
export const isSchoolwork = member => Object.hasOwn(taskActions, member.type) || isCorrection(member)
export const schoolworkSubject = (member, fallback = '作業') => [
  member.task_title || fallback,
  isCorrection(member) && Number.isInteger(member.round) ? '第 ' + member.round + ' 輪' : null,
].filter(Boolean).join(' · ')
export const studentLabel = student => student ?
  [student.seat == null ? null : student.seat + '號', student.name].filter(Boolean).join(' ') || '—' : '—'

const schoolworkFields = {
  'task.update': {
    title: TASK_EDIT_LABELS.title, task_type: TASK_EDIT_LABELS.task_type,
    due_on: TASK_EDIT_LABELS.due_on, page_text: TASK_EDIT_LABELS.page_text,
    published_on: '發布日', assignee_ids: '指派對象', subject: '科目',
  },
  'task.void': { voided: '狀態' },
  'task.restore': { voided: '狀態' },
  'correction.set_due': { due_on: '期限' },
}

function assignmentLabel(value) {
  return Array.isArray(value) && value.length ? '指定 ' + value.length + ' 人' : '全班'
}

function fieldValue(field, value) {
  if (field === 'voided') return value ? '已作廢' : '使用中'
  if (field === 'assignee_ids') return assignmentLabel(value)
  if (field === 'due_on' || field === 'published_on') return value ? formatJournalDate(value) : '未設定'
  return value || '（空白）'
}

export function schoolworkChanges(member) {
  if (member.type === 'task.create' && member.committed) {
    const values = new Map(member.changes?.map(({ field, after }) => [field, after]))
    const due = values.get('due_on')
    const assignees = values.get('assignee_ids')
    const subject = values.get('subject')
    const parts = [values.get('title') || schoolworkSubject(member)]
    if (due) parts.push('截止 ' + shortDay.format(new Date(due + 'T00:00:00+08:00')))
    if (Array.isArray(assignees) && assignees.length) parts.push(assignmentLabel(assignees))
    return [
      { label: '作業', before: '尚未建立', after: parts.join(' · ') },
      ...(subject ? [{ label: '科目', before: '尚未建立', after: subject }] : []),
    ]
  }
  const fields = schoolworkFields[member.type] ?? {}
  return Object.entries(fields).flatMap(([field, label]) => {
    const { before, after } = member.changes?.find(change => change.field === field) ?? {}
    if (before === undefined || after === undefined || before === after) return []
    if (field === 'assignee_ids' && Array.isArray(before) && Array.isArray(after) &&
      before.length === after.length && before.every(id => after.includes(id))) return []
    return [{ label, before: fieldValue(field, before), after: fieldValue(field, after) }]
  })
}

export function schoolworkOriginal(member) {
  const fields = schoolworkChanges(member)
  return fields.length ? '小野修改前：' + fields.map(({ label, before }) => label + ' ' + before).join('、') : ''
}
const classroomActions = {
  'class.update_info': '改村莊基本資訊',
  'student.add': '新增村民',
  'student.update_profile': '改村民資料',
  'student.set_enrollment': '改在學狀態',
  'student.set_exempt_rules': '改自動免交規則',
  'student.set_exempt_subjects': '改不用交的科目',
  'group.assign_students': '小隊分配',
  'announcement.remove': '移除公告',
  'seating.save': '調整座位表',
}
const managementActions = {
  'duty.set': '設定值日生',
  'job.retire': '停用職務',
  'job.set_assignees': '指派村民',
  'rule.retire': '停用規則',
}
const villageSettingLabels = {
  taskTypes: '任務類型', subjects: '科目', semesterPeriods: '學期區間', ruleCategories: '類別管理',
  shopMeta: '商店資訊', currency: '貨幣設定', correctionOverdueGraceDays: '逾期寬限天數',
  currentSemester: '當前學期', dutyJobId: '值日職務', schoolCommentClass: '年級和班序',
}

const commentFieldLabels = { observation: '觀察紀錄', comment: '評語', motto: '箴言' }
const assessmentBehaviorFields = new Set(behaviorGroups.flatMap(({ items, suggestionKey }) => [
  ...items.map(({ key }) => key), suggestionKey,
]))
const assessmentRecordFields = new Set(recordFields.map(({ key }) => key))
const commentSummaryLabels = [
  '改評語', '鎖定評語', '解除鎖定評語', '鎖定箴言', '解除鎖定箴言', '改評語鎖定', '改評量',
]

export function commentSubject(member) {
  if (!commentTypes.has(member.type)) return ''
  const fields = new Set(member.changes?.map(({ field }) => field))
  let labels = []
  if (member.type === 'comment.save') {
    labels = Object.entries(commentFieldLabels).filter(([field]) => fields.has(field)).map(([, label]) => label)
  } else if (member.type === 'comment_assessment.save') {
    if ([...fields].some(field => assessmentBehaviorFields.has(field))) labels.push('行為')
    if ([...fields].some(field => assessmentRecordFields.has(field))) labels.push('多元表現')
  }
  return [labels.join('、'), member.semester].filter(Boolean).join(' · ')
}

function action(member) {
  if (isCheckIn(member)) return '點收'
  if (member.type === 'points.adjust' || member.type === 'points.apply_rule') {
    return member.amount > 0 ? '加分' : member.amount < 0 ? '扣分' : '調整點數'
  }
  if (member.type === 'product.save') {
    return member.changes?.some(change => Object.hasOwn(change, 'before')) ? '改商品' : '新增商品'
  }
  if (member.type === 'class.set_status') {
    const status = member.status ?? member.changes?.find(({ field }) => field === 'status')?.after
    return status === 'archived' ? '封存這個班' : '取消封存'
  }
  if (member.type === 'group.save' || member.type === 'announcement.save') {
    const edited = member.changes?.length === 0 || member.changes?.some(change => Object.hasOwn(change, 'before'))
    if (member.type === 'group.save') return edited ? '改小隊名稱與組長' : '新增小隊'
    return edited ? '改公告' : '新增公告'
  }
  if (member.type === 'job.save' || member.type === 'rule.save') {
    const edited = !member.changes?.length || member.changes.some(change => Object.hasOwn(change, 'before'))
    return (edited ? '改' : '新增') + (member.type === 'job.save' ? '職務' : '規則')
  }
  if (member.type === 'setting.set') {
    const key = member.setting?.key
    return '改' + (Object.hasOwn(villageSettingLabels, key) ? villageSettingLabels[key] : '村莊設定')
  }
  if (member.type === 'comment.save') return '改評語'
  if (member.type === 'comment_assessment.save') return '改評量'
  if (member.type === 'comment.set_lock') {
    if (member.changes?.length !== 1) return '改評語鎖定'
    const [{ field, after }] = member.changes
    return (after ? '鎖定' : '解除鎖定') + (field === 'comment_locked' ? '評語' : '箴言')
  }
  if (Object.hasOwn(managementActions, member.type)) return managementActions[member.type]
  return classroomActions[member.type] ?? taskActions[member.type] ?? correctionActions[member.type] ?? ledgerActions[member.type] ??
    productActions[member.type] ?? teacherUndoActions[member.type] ?? '記錄'
}
export const requiresReview = member => member.result === 'unavailable' ||
  (member.result === 'changed' && !(member.type === 'shop.purchase' && member.itemStatus === 'used'))

export const resultLabels = {
  committed: '已記錄', not_committed: '原本未成立', correctable: '可更正', undone: '已撤銷',
  previously_undone: '先前已撤銷', changed: '後來被改過', unavailable: '需處理',
}

export function actionLabel(member, reversal = false) {
  if (isLedger(member) || isProduct(member)) return action(member)
  if (Object.hasOwn(managementActions, member.type) ||
      member.type === 'job.save' || member.type === 'rule.save' || member.type === 'setting.set') return action(member)
  if (reversal) {
    if (Object.hasOwn(teacherUndoActions, member.type)) return action(member)
    if (isCheckIn(member)) return STATUS[member.status] ? '點收：' + STATUS[member.status] : '點收'
    if (Number.isFinite(member.amount) && member.amount !== 0) {
      return (member.amount > 0 ? '加 ' : '扣 ') + Math.abs(member.amount) + ' 分'
    }
    return action(member)
  }
  if (isCheckIn(member)) return [member.task_title, STATUS[member.status]].filter(Boolean).join(' · ') || '點收'
  if (isSchoolwork(member)) return [action(member), schoolworkSubject(member, '')].filter(Boolean).join(' ')
  return [action(member), Number.isFinite(member.amount) ? signed(member.amount) : null].filter(Boolean).join(' ')
}

export function historyCurrencyNames(rows) {
  const { base, tier1, tier2 } = settingsSnapshot(rows).byAddress.get('currency').value
  return { point: base.name, fish: tier1.name, cookie: tier2.name }
}

export function ledgerShopSubject(member, currencyNames) {
  if (member.type === 'tx.correct') {
    const change = member.changes?.find(({ field }) => field === 'amount')
    if (!change) return ''
    const { before, after } = change
    const amounts = [before !== after && Number.isFinite(before) ? signed(before) : null,
      Number.isFinite(after) ? signed(after) : null].filter(Boolean)
    return amounts.length ? [amounts.join(' → '), currencyNames.point].filter(Boolean).join(' ') : ''
  }
  if (member.type === 'shop.purchase') {
    const amount = Number.isFinite(member.amount) ? [signed(member.amount), currencyNames.point].filter(Boolean).join(' ') : null
    return [member.product?.name, amount].filter(Boolean).join(' · ')
  }
  return isProduct(member) || member.type === 'inventory.use' ? member.product?.name : ''
}

const productFields = {
  name: '商品名稱', icon: '圖示', price: '價格', stock: '庫存', initial_stock: '初始庫存',
  description: '描述', disabled: '狀態',
}

function productPrice(price, unit, currencyNames) {
  return [Number.isFinite(price) ? price : null, Object.hasOwn(currencyNames, unit) ? currencyNames[unit] : null]
    .filter(value => value != null && value !== '').join(' ')
}

function productFieldValue(field, value) {
  if (field === 'disabled') return value ? '已停用' : '使用中'
  if (field === 'stock' || field === 'initial_stock') return value ?? '未設定'
  return value || '（空白）'
}

export function currentProduct(member, rows) {
  return rows.find(row => row.entity === 'product' && row.key.product_id === member.product?.id)?.value
}

export function productChanges(member, current, currencyNames) {
  const fields = new Map(member.changes?.filter(({ field }) => field === 'price_unit' || Object.hasOwn(productFields, field))
    .map(change => [change.field, change]))
  if (member.type === 'product.save' && member.committed && action(member) === '新增商品') {
    const name = fields.get('name')?.after ?? member.product?.name
    const price = productPrice(fields.get('price')?.after, fields.get('price_unit')?.after, currencyNames)
    const stock = fields.get('stock')
    const after = [name, price, stock && '庫存 ' + productFieldValue('stock', stock.after)].filter(Boolean).join(' · ')
    return after ? [{ label: '商品', before: '尚未建立', after }] : []
  }
  const changed = field => fields.has(field) && Object.hasOwn(fields.get(field), 'before') &&
    Object.hasOwn(fields.get(field), 'after') && fields.get(field).before !== fields.get(field).after
  return Object.entries(productFields).flatMap(([field, label]) => {
    if (field === 'price') {
      if (!changed('price') && !changed('price_unit')) return []
      const price = side => productPrice(fields.get('price')?.[side] ?? current?.price,
        fields.get('price_unit')?.[side] ?? current?.price_unit, currencyNames)
      return [{ label, before: price('before'), after: price('after') }]
    }
    if (!changed(field)) return []
    const { before, after } = fields.get(field)
    return [{ label, before: productFieldValue(field, before), after: productFieldValue(field, after) }]
  })
}

export function productOriginal(member, current, currencyNames) {
  if (member.type !== 'product.save' || action(member) !== '改商品') return ''
  const fields = productChanges(member, current, currencyNames)
  return fields.length ? '小野修改前：' + fields.map(({ label, before }) => label + ' ' + before).join('、') : ''
}

const itemStatusLabels = { held: '目前在背包', used: '目前已使用', returned: '目前已退貨' }

export function changeDescription(member) {
  if (member.result === 'changed' && Object.hasOwn(itemStatusLabels, member.itemStatus)) {
    return itemStatusLabels[member.itemStatus]
  }
  if (member.point_changes?.length) return member.point_changes.map(({ original_amount, amount, current_amount }) => {
    const amounts = ['原本 ' + signed(original_amount)]
    if (Number.isFinite(amount) && amount !== current_amount) amounts.push('手改為 ' + signed(amount))
    if (Number.isFinite(current_amount)) amounts.push('目前 ' + signed(current_amount))
    return amounts.join('，')
  }).join('；')
  if (member.result === 'changed' && member.current_status && STATUS[member.current_status]) {
    return '目前為' + STATUS[member.current_status]
  }
  return ''
}

const classroomSummaryUnits = {
  '改村莊基本資訊': '', '封存這個班': '', '取消封存': '',
  '新增村民': '人', '改村民資料': '人', '改在學狀態': '人', '改自動免交規則': '人', '改不用交的科目': '人', '小隊分配': '人',
  '新增小隊': '隊', '改小隊名稱與組長': '隊',
  '新增公告': '則', '改公告': '則', '移除公告': '則', '調整座位表': '',
}

function classroomSummaryTargets(member, unit) {
  if (!unit) return [true]
  if (unit === '隊') return [member.group?.key]
  if (unit === '則') return [member.announcement?.id]
  if (member.type === 'group.assign_students') return (member.students ?? []).map(student => student.id)
  return [member.student?.id]
}

const managementSummaryUnits = {
  '發放薪資': '人', '發放值日薪資': '人', '設定值日生': '天',
  '新增職務': '項', '改職務': '項', '停用職務': '項', '指派村民': '人',
  '新增規則': '條', '改規則': '條', '停用規則': '條',
  '改任務類型': '', '改科目': '', '改學期區間': '', '改當前學期': '', '改年級和班序': '',
  '改類別管理': '', '改商店資訊': '', '改貨幣設定': '', '改逾期寬限天數': '', '改值日職務': '',
}

function managementSummaryTargets(member, unit) {
  if (unit === '人') return (member.students ?? []).map(student => student.id)
  if (unit === '天') return [member.date]
  if (unit === '項') return [member.job?.id]
  if (unit === '條') return [member.rule?.id]
  return []
}

function summarizeMembers(members, reversal = false) {
  const groups = new Map()
  for (const member of members) {
    if (!member.committed) continue
    const key = action(member)
    if (!reversal && Object.hasOwn(managementSummaryUnits, key)) {
      const targets = groups.get(key) ?? new Set()
      for (const id of managementSummaryTargets(member, managementSummaryUnits[key])) {
        if (id) targets.add(id)
      }
      groups.set(key, targets)
      continue
    }
    const unit = reversal ? undefined : classroomSummaryUnits[key]
    if (unit !== undefined) {
      const targets = groups.get(key) ?? new Set()
      for (const id of classroomSummaryTargets(member, unit)) {
        if (id) targets.add(id)
      }
      if (targets.size) groups.set(key, targets)
      continue
    }
    const target = isProduct(member) ? member.product?.id :
      !reversal && Object.hasOwn(taskActions, member.type) ? member.task_id : member.student?.id
    const affected = reversal && member.reversal_amounts
    if (!target && !affected) continue
    const targets = groups.get(key) ?? new Set()
    if (affected) {
      for (const { student } of affected) targets.add(student.id)
    } else {
      targets.add(target)
    }
    groups.set(key, targets)
  }
  const labels = reversal ?
    ['加分', '扣分', '調整點數', '點收', ...Object.values(correctionActions), ...Object.values(ledgerActions),
      ...Object.values(teacherUndoActions), '記錄'] :
    ['點收', '加分', '扣分', '調整點數', ...taskLabels, ...Object.values(correctionActions),
      ...Object.values(ledgerActions), ...productLabels, ...Object.keys(classroomSummaryUnits),
      ...Object.keys(managementSummaryUnits), ...commentSummaryLabels]
  const summary = labels.flatMap(label => {
    if (!groups.has(label)) return []
    const unit = (!reversal ? managementSummaryUnits[label] : undefined) ?? classroomSummaryUnits[label] ?? (productLabels.includes(label) ? '項' :
      !reversal && taskLabels.includes(label) ? '份' : '人')
    const count = groups.get(label).size
    return [unit && (reversal || count || !Object.hasOwn(managementSummaryUnits, label)) ? label + ' ' + count + ' ' + unit : label]
  }).join('、')
  if (!summary) return '沒有記錄成立'
  if (!reversal) return summary
  const teacherCount = members.filter(member => member.by === 'teacher').length
  return '撤銷' + summary + (teacherCount ? '，其中 ' + teacherCount + ' 筆是你在網站上記的' : '')
}

function historyItem(batch, time, members, reversal, id = batch.batch_id) {
  const counts = {
    review: members.filter(requiresReview).length,
    undone: members.filter(member => member.result === 'undone').length,
    previous: members.filter(member => member.result === 'previously_undone').length,
    committed: members.filter(member => member.committed).length,
  }
  return {
    id, batch, time, reversal, timeLabel: clock.format(time), summary: summarizeMembers(members, reversal), counts,
    members: reversal ? members : [...members].sort((a, b) => Number(requiresReview(b)) - Number(requiresReview(a))),
  }
}

export function agentHistoryBatches(batches, date, attention, rows = []) {
  const itemStatuses = new Map(rows.filter(row => row.entity === 'inventory_item' && !row.incomplete)
    .map(row => [row.key.item_id, row.value?.status]))
  const conflicts = new Set(attention.filter(record => record.code === 'UNDO_CONFLICT' &&
    record.operation.type === 'op.undo' && record.receipt?.op_id === record.op_id &&
    record.receipt.status === 'rejected').map(record => record.operation.payload.target_op_id))
  return batches.flatMap(batch => {
    const time = Date.parse(batch.effective_at)
    if (!Number.isFinite(time) || day.format(time) !== date) return []
    const visible = (batch.members ?? []).filter(member => member.is_new && agentHistorySummaryTypes.has(member.type))
    const members = visible.filter(member => !undoTypes.has(member.type))
      .map(member => member.can_undo && conflicts.has(member.op_id) ?
        { ...member, result: 'changed', can_undo: false } : member)
      .map(member => member.result === 'changed' && (member.type === 'shop.purchase' || member.type === 'inventory.use') ?
        { ...member, itemStatus: itemStatuses.get(member.item_id) } : member)
    const undoMembers = visible.filter(member => undoTypes.has(member.type))
    const items = []
    if (members.length) items.push(historyItem(batch, time, members, false))
    if (undoMembers.length) {
      const targets = undoMembers.filter(member => member.committed).flatMap(member =>
        (member.undo_targets ?? []).map((target, index) => ({
          ...target, committed: true, result: 'undone', can_undo: false,
          cancelled_proposal_count: index === 0 ? member.cancelled_proposal_count : 0,
        })))
      items.push(historyItem(batch, time, targets, true, members.length ? batch.batch_id + ':undo' : batch.batch_id))
    }
    return items
  }).sort((a, b) => b.time - a.time)
}
