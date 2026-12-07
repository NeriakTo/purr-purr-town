import { expect, test } from 'vitest'
import { agentHistoryBatches } from './agent-history-model.js'

const student = seat => ({ id: '測試學生' + seat, seat, name: '測試0' + seat })
const group = { key: 'A', name: '合成小隊' }
const announcement = id => ({ id, text: '合成公告' })
const change = (field, before, after) => ({ field, before, after })

function summary(...members) {
  const batch = {
    batch_id: '合成批次', effective_at: '2026-12-08T00:00:00+08:00',
    members: members.map(member => ({ is_new: true, committed: true, ...member })),
  }
  return agentHistoryBatches([batch], '2026-12-08', [])[0].summary
}

const classInfo = { type: 'class.update_info' }
const seating = { type: 'seating.save', students: [student(1)] }
const added = { type: 'student.add', student: student(1) }
const profile = { type: 'student.update_profile', student: student(1) }
const teamEdit = { type: 'group.save', group, changes: [change('name', '合成原小隊', group.name)] }
const bulletin = id => ({ type: 'announcement.save', announcement: announcement(id), changes: [{ field: 'text', after: '合成公告' }] })

test('班級設定與座位表標題只列一次且不計數', () => {
  expect(summary(classInfo, classInfo)).toBe('改村莊基本資訊')
  expect(summary(seating, seating)).toBe('調整座位表')
})

test('名冊、小隊與公告依各動作的對象去重', () => {
  expect(summary(added, profile, profile)).toBe('新增村民 1 人、改村民資料 1 人')
  expect(summary(
    { type: 'group.assign_students', students: [student(1), student(2)] },
    { type: 'group.assign_students', students: [student(2), student(3)] },
  )).toBe('小隊分配 3 人')
  expect(summary(teamEdit, teamEdit)).toBe('改小隊名稱與組長 1 隊')
  expect(summary(bulletin(1), bulletin(2), bulletin(1))).toBe('新增公告 2 則')
})

test('班級操作標題依指定順序接在既有動作後', () => {
  const members = [
    { type: 'points.adjust', amount: 2, student: student(1) },
    { type: 'product.retire', product: { id: '合成商品' } },
    classInfo, { type: 'class.set_status', status: 'archived' }, { type: 'class.set_status', status: 'active' },
    added, profile, { type: 'student.set_enrollment', student: student(2) },
    { type: 'student.set_exempt_rules', student: student(3) },
    { type: 'group.assign_students', students: [student(1)] },
    { type: 'group.save', group, changes: [{ field: 'name', after: group.name }] }, teamEdit, bulletin(1),
    { type: 'announcement.save', announcement: announcement(1), changes: [] },
    { type: 'announcement.remove', announcement: announcement(1) }, seating,
  ]
  expect(summary(...members.slice().reverse())).toBe([
    '加分 1 人', '停用商品 1 項', '改村莊基本資訊', '封存這個班', '取消封存',
    '新增村民 1 人', '改村民資料 1 人', '改在學狀態 1 人', '改自動免交規則 1 人', '小隊分配 1 人',
    '新增小隊 1 隊', '改小隊名稱與組長 1 隊', '新增公告 1 則', '改公告 1 則', '移除公告 1 則', '調整座位表',
  ].join('、'))
})

test('未成立的班級動作與沒有對象的舊類型不計入批次標題', () => {
  expect(summary({ ...classInfo, committed: false }, { type: 'points.adjust', amount: 2 })).toBe('沒有記錄成立')
  expect(summary({ type: 'points.adjust', amount: 2, student: student(1) })).toBe('加分 1 人')
})
