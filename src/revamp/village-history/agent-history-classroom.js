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
