import { expect, it } from 'vitest'
import { editSquad, moveSquadMembers, rebaseSquadDraft, squadOf, squadOperations, squadSnapshot, startSquadDraft, unassignedMembers, visibleUnassigned } from './squad-model.js'

const student = (id, seat, group, enrollment = 'enrolled', options = {}) => ({
  entity: 'student', key: { student_id: id }, rev: 2,
  value: { name: `測試${id}`, seat_number: seat, group_key: group, enrollment_status: enrollment }, ...options,
})
const group = { entity: 'group', key: { group_key: 'A' }, rev: 4, value: { name: '測試小隊', leader_student_id: 's1' } }
const rows = [group, student('s1', 1, 'A'), student('s2', 2, 'A'), student('s3', 3, null),
  student('s4', 4, 'G'), student('s5', 5, 'A', 'home_study'), student('s6', 6, 'A', 'transferred'),
  student('s7', 7, 'A', 'archived'), student('s8', 8, 'A', 'enrolled', { incomplete: true })]
const draftOf = (input = rows) => startSquadDraft(squadSnapshot(input))

it('篩掉非六隊、非在學與不完整列，清空只送兩位在學隊員並清除組長', () => {
  const draft = draftOf()
  const next = moveSquadMembers(draft, 'A', 'unassigned', new Set(draft.base.students.keys()))
  expect(squadOf(next, 'A').members).toEqual([])
  expect(unassignedMembers(next).map(item => item.id)).toEqual(['s1', 's2', 's3'])
  expect(squadOperations(next)).toEqual({ items: [
    { type: 'group.assign_students', input: { items: [
      { student_id: 's1', group_key: 'unassigned', expect: { rev: 2 } },
      { student_id: 's2', group_key: 'unassigned', expect: { rev: 2 } },
    ] } },
    { type: 'group.save', input: { group_key: 'A', name: '測試小隊', leader_student_id: null, expect: { rev: 4 } } },
  ] })
})

it('姓名與座號都能搜尋待分配村民，重複移入和回到原分配不入列', () => {
  const draft = draftOf()
  const [bySeat] = visibleUnassigned(unassignedMembers(draft), ' 3 ')
  expect(bySeat.id).toBe('s3')
  expect(visibleUnassigned(unassignedMembers(draft), '測試S3')).toEqual([bySeat])
  const ids = new Set(['s3'])
  const assigned = moveSquadMembers(draft, 'unassigned', 'A', ids)
  expect(squadOperations(moveSquadMembers(assigned, 'unassigned', 'A', ids))).toEqual(squadOperations(assigned))
  expect(squadOperations(moveSquadMembers(assigned, 'A', 'unassigned', ids))).toEqual({ items: [] })
})

it('名稱空白恢復預設，保留組長欄和之前待送版本，超過 100 字擋下', () => {
  const draft = draftOf([{ ...group, pendingOperations: [{ op_id: '測試前筆' }] }])
  expect(squadOperations(editSquad(draft, 'A', { name: '  ' }))).toEqual({ items: [{
    type: 'group.save', input: { group_key: 'A', name: 'A 小隊', expect: { after_op: '測試前筆' } },
  }] })
  expect(squadOperations(editSquad(draft, 'A', { name: '喵'.repeat(101) })))
    .toEqual({ problem: '小隊名稱須為 1 到 100 字。' })
})

it('OP-08 超量時保留 201 位草稿，移回一位後可送其餘 200 位', () => {
  const draft = draftOf(Array.from({ length: 201 }, (_, index) => student(String(index), index, null)))
  const tooMany = moveSquadMembers(draft, 'unassigned', 'A', new Set(draft.base.students.keys()))
  expect(squadOperations(tooMany)).toEqual({ problem: '一次最多變更 200 位村民。' })
  expect(squadOf(tooMany, 'A').members).toHaveLength(201)
  const allowed = moveSquadMembers(tooMany, 'A', 'unassigned', new Set(['0']))
  expect(squadOperations(allowed).items[0].input.items).toHaveLength(200)
})

it('確認時顯示異動同列的新值，保留未衝突編輯', () => {
  const draft = editSquad(moveSquadMembers(draftOf(), 'unassigned', 'A', new Set(['s3'])), 'A', { name: '測試新名', leader: 's3' })
  const latest = squadSnapshot([...rows.filter(row => row.key.student_id !== 's3'), student('s3', 3, 'B', 'enrolled', { rev: 3 })])
  const reviewed = rebaseSquadDraft(draft, latest)
  expect(squadOf(reviewed, 'A')).toMatchObject({ displayName: '測試新名', leader: { id: 's1' } })
  expect(squadOf(reviewed, 'B').members.map(item => item.id)).toEqual(['s3'])
  expect(squadOperations(reviewed)).toEqual({ items: [{
    type: 'group.save', input: { group_key: 'A', name: '測試新名', expect: { rev: 4 } },
  }] })
})

it('組長移出草稿因同列版本改變而撤回時保留實際組長', () => {
  const draft = moveSquadMembers(draftOf(), 'A', 'unassigned', new Set(['s1']))
  const latest = squadSnapshot([group, student('s1', 1, 'A', 'enrolled', { rev: 3 })])
  const reviewed = rebaseSquadDraft(draft, latest)
  expect(squadOf(reviewed, 'A').leader?.id).toBe('s1')
  expect(squadOperations(reviewed)).toEqual({ items: [] })
})
