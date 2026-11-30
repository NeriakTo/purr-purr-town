import { requireText } from '../ops/validation.js'

export const SQUAD_CODES = ['A', 'B', 'C', 'D', 'E', 'F']
const unassigned = 'unassigned'
const defaultName = code => `${code} 小隊`
const eligibleGroup = code => SQUAD_CODES.includes(code) || code === null || code === '' || code === unassigned

function basisOf(row) {
  const last = row?.pendingOperations?.at(-1)
  return last ? { after_op: last.op_id } : { rev: row?.rev ?? 0 }
}

export function squadSnapshot(rows) {
  const students = new Map(rows.filter(({ entity, incomplete, value }) => entity === 'student' && !incomplete
    && value?.enrollment_status === 'enrolled' && eligibleGroup(value.group_key))
    .sort((a, b) => (a.value.seat_number ?? Infinity) - (b.value.seat_number ?? Infinity)
      || a.key.student_id.localeCompare(b.key.student_id))
    .map(row => {
      const { student_id: id } = row.key
      const { name, seat_number: seat, group_key } = row.value
      return [id, { id, name, seat, group: group_key || unassigned, expect: basisOf(row), lastOp: row.last_op_id }]
    }))

  const groupRows = new Map(rows.filter(row => row.entity === 'group')
    .map(row => [row.key.group_key, row]))
  const groups = new Map(SQUAD_CODES.map(code => {
    const row = groupRows.get(code)
    return [code, {
      code, name: row?.value?.name || defaultName(code), leader: row?.value?.leader_student_id ?? null,
      expect: basisOf(row), lastOp: row?.last_op_id, incomplete: Boolean(row?.incomplete),
    }]
  }))
  return { students, groups }
}

export function startSquadDraft(base) {
  return { base, assignments: new Map(), details: new Map() }
}

function membersOf(draft, group) {
  return [...draft.base.students.values()].filter(student => (draft.assignments.get(student.id) ?? student.group) === group)
}

export function squadOf(draft, code) {
  const { name, leader = null } = draft.details.get(code) ?? draft.base.groups.get(code)
  const members = membersOf(draft, code)
  return { code, name, displayName: name.trim() || defaultName(code), members, leader: members.find(student => student.id === leader) }
}

export const unassignedMembers = draft => membersOf(draft, unassigned)

export function visibleUnassigned(members, search) {
  const term = search.trim().toLocaleLowerCase()
  return members.filter(({ seat, name }) => String(seat ?? '').includes(term) || name.toLocaleLowerCase().includes(term))
}

export function editSquad(draft, code, patch, clearedByMove = false) {
  const details = new Map(draft.details)
  const base = draft.base.groups.get(code)
  const current = details.get(code) ?? { name: base.name, leader: base.leader }
  const next = { ...current, ...patch }
  if (Object.hasOwn(patch, 'leader')) next.clearedByMove = clearedByMove
  if (next.name === base.name && next.leader === base.leader) details.delete(code)
  else details.set(code, next)
  return { ...draft, details }
}

// 每次只移動目前在來源區的村民。離開目前小隊的組長同步清空。
export function moveSquadMembers(draft, from, to, ids) {
  const assignments = new Map(draft.assignments)
  const moving = membersOf(draft, from).filter(student => ids.has(student.id))
  for (const student of moving) {
    if (to === student.group) assignments.delete(student.id)
    else assignments.set(student.id, to)
  }
  const next = { ...draft, assignments }
  if (from === unassigned) return next
  const leader = (draft.details.get(from) ?? draft.base.groups.get(from)).leader
  return moving.some(student => student.id === leader) ? editSquad(next, from, { leader: null }, true) : next
}

export function squadOperations(draft) {
  if (draft.assignments.size > 200) return { problem: '一次最多變更 200 位村民。' }
  const items = []
  if (draft.assignments.size) {
    items.push({ type: 'group.assign_students', input: { items: [...draft.assignments].map(([student_id, group_key]) =>
      ({ student_id, group_key, expect: draft.base.students.get(student_id).expect })) } })
  }
  for (const [group_key, detail] of draft.details) {
    const base = draft.base.groups.get(group_key)
    const name = detail.name.trim() || defaultName(group_key)
    try {
      requireText(detail.name.trim() ? detail.name : name, 'name', 1, 100)
    } catch {
      return { problem: '小隊名稱須為 1 到 100 字。' }
    }
    const leader = detail.leader
    if (name === base.name && leader === base.leader) continue
    if (base.incomplete) return { problem: '小隊資料有更新，請確認後再儲存。' }
    const input = { group_key, name, expect: base.expect }
    if (leader !== base.leader) input.leader_student_id = leader
    items.push({ type: 'group.save', input })
  }
  return { items }
}

function sameBasis(previous, current) {
  if (!previous || !current || current.incomplete) return false
  const old = previous.expect
  const next = current.expect
  return old.after_op ? old.after_op === (next.after_op ?? current.lastOp)
    : next.rev === old.rev
}

export function rebaseSquadDraft(draft, base) {
  const assignments = new Map([...draft.assignments].filter(([id]) => sameBasis(draft.base.students.get(id), base.students.get(id))))
  const next = { base, assignments, details: new Map() }
  for (const [code, detail] of draft.details) {
    const previous = draft.base.groups.get(code)
    const current = base.groups.get(code)
    if (!sameBasis(previous, current)) continue
    const members = membersOf(next, code)
    const invalidLeader = detail.leader !== previous.leader && detail.leader !== null
      && !members.some(student => student.id === detail.leader)
    const moveDropped = detail.clearedByMove && members.some(student => student.id === current.leader)
    const leader = invalidLeader || moveDropped ? current.leader : detail.leader
    if (detail.name !== current.name || leader !== current.leader) next.details.set(code, { ...detail, leader })
  }
  return next
}
