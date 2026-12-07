import { avatarName, parseAvatarKey } from '../avatar/catalog.js'
import { ANNOUNCEMENT_COLOR_NAMES, announcementColor } from '../board/board-announcement.js'
import { ENROLLMENT } from '../passport/passport-model.js'
import { studentLabel } from './agent-history-model.js'

const destinations = {
  'class.update_info': '村莊基本資訊',
  'class.set_status': '這個班的封存',
  'group.assign_students': '小隊分配',
  'seating.save': '座位表',
}
const studentTypes = new Set(['student.add', 'student.update_profile', 'student.set_enrollment', 'student.set_exempt_rules'])
const announcementTypes = new Set(['announcement.save', 'announcement.remove'])

export function isClassroom(member) {
  return Object.hasOwn(destinations, member.type) || studentTypes.has(member.type) ||
    member.type === 'group.save' || announcementTypes.has(member.type)
}

const groupName = group => group?.name ?? (group?.key ? group.key + ' 小隊' : '')
const firstLine = text => text?.split(/\r\n|\r|\n/, 1)[0] ?? ''

export function classroomSubject(member) {
  if (member.type === 'group.assign_students' && member.students) {
    return new Set(member.students.map(student => student.id)).size + ' 人'
  }
  if (member.type === 'group.save') return groupName(member.group)
  if (announcementTypes.has(member.type)) return firstLine(member.announcement?.text)
  return ''
}

export function classroomCorrectionSubject(member) {
  if (studentTypes.has(member.type)) return member.student ? studentLabel(member.student) : '村民'
  if (member.type === 'group.save') return groupName(member.group) || '小隊'
  if (announcementTypes.has(member.type)) {
    const letters = Array.from(member.announcement?.text ?? '')
    return letters.length ? '公告 ' + letters.slice(0, 12).join('').replace(/\s+/g, ' ') +
      (letters.length > 12 ? '…' : '') : '公告'
  }
  return destinations[member.type]
}

const classFields = { name: '村莊名稱', alias: '村莊別名', school_year: '學年度', teacher_name: '村長姓名' }
const profileFields = { name: '村民姓名', seat_number: '座號', avatar: '頭像' }
const groupFields = { name: '小隊名稱', leader: '組長' }
const announcementFields = { text: '公告內容', color: '顏色', rotation: '擺放角度', removed: '狀態' }
const fieldsByType = {
  'class.update_info': classFields,
  'student.update_profile': profileFields,
  'student.set_enrollment': { enrollment_status: '在學狀態' },
  'student.set_exempt_rules': { exempt_rules: '自動免交規則' },
  'group.save': groupFields,
  'announcement.save': announcementFields,
  'announcement.remove': { removed: '狀態' },
}
const blank = value => value || '（空白）'
const seatNumber = value => value == null ? '（空白）' : value + ' 號'
const ruleCount = value => value.length ? value.length + ' 條' : '尚未設定'
const groupValue = value => groupName(value) || '待分配'
const valueFormats = {
  seat_number: seatNumber,
  avatar: value => avatarName(parseAvatarKey(value)) ?? '沒有頭像',
  enrollment_status: value => ENROLLMENT[value] ?? '（空白）',
  leader: value => value ? studentLabel(value) : '沒有組長',
  text: blank,
  color: value => ANNOUNCEMENT_COLOR_NAMES[announcementColor(value)],
  rotation: value => !Number.isFinite(value) || value === 0 ? '不傾斜' : value > 0 ? '向右傾斜' : '向左傾斜',
  removed: value => value ? '已移除' : '公告中',
  exempt_rules: ruleCount,
}

function sameRules(before, after) {
  return before.length === after.length && before.every((rule, index) =>
    rule.keyword === after[index].keyword && rule.taskType === after[index].taskType)
}

function changedValues(member) {
  return Object.entries(fieldsByType[member.type] ?? {}).flatMap(([field, label]) => {
    const change = member.changes?.find(entry => entry.field === field)
    if (!change || !Object.hasOwn(change, 'before') || change.before === change.after) return []
    if (field === 'exempt_rules' && sameRules(change.before, change.after)) return []
    const format = valueFormats[field] ?? blank
    const before = format(change.before)
    const after = format(change.after)
    if (['color', 'rotation', 'leader'].includes(field) && before === after) return []
    return [{ field, label, before, after: field === 'exempt_rules' && before === after ? after + '（內容有改）' : after }]
  })
}

const valueAfter = (member, field) => member.changes?.find(entry => entry.field === field)?.after
const created = (label, after, field) => [{ label, before: '尚未建立', after, field }]

export function classroomChanges(member, rows) {
  if (member.type === 'student.add' && member.committed) {
    const groupKey = valueAfter(member, 'group_key')
    const group = groupKey && rows.find(row => row.entity === 'group' && row.key.group_key === groupKey)
    const parts = [valueAfter(member, 'name') ?? member.student?.name,
      seatNumber(valueAfter(member, 'seat_number') ?? member.student?.seat)]
    if (groupKey) parts.push(groupName({ key: groupKey, name: group?.value?.name }))
    return created('村民', parts.filter(Boolean).join(' · '))
  }
  if (member.type === 'group.assign_students') {
    return (member.changes ?? []).flatMap(({ field, student, before, after }) =>
      field === 'group' && before?.key !== after?.key ?
        [{ key: student?.id, label: studentLabel(student), before: groupValue(before), after: groupValue(after) }] : [])
  }
  const isNew = member.committed && member.changes?.length &&
    member.changes.every(change => !Object.hasOwn(change, 'before'))
  if (isNew && member.type === 'group.save') {
    const leader = valueAfter(member, 'leader')
    const name = valueAfter(member, 'name') ?? groupName(member.group)
    return created('小隊', leader ? name + ' · 組長 ' + studentLabel(leader) : name)
  }
  if (isNew && member.type === 'announcement.save') {
    return created('公告', valueAfter(member, 'text') ?? '', 'text')
  }
  return changedValues(member)
}

export function announcementFullText(member, changes) {
  if (member.type === 'announcement.remove' && member.announcement?.text) {
    return [{ text: member.announcement.text }]
  }
  const text = changes.find(change => change.field === 'text')
  if (!text) return []
  return text.label === '公告' ? [{ text: text.after }] :
    [{ label: '修改前', text: text.before }, { label: '修改後', text: text.after }]
}

export const announcementPreview = firstLine
