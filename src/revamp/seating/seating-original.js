import { isInside, resizeSeating, studentLabel } from './seating-model.js'

// 座位表存檔最多 50 行、50 列。更大的歷史位置鍵不可能對應可用格子。
const largestSavedGrid = { rows: 50, cols: 50 }

function previousFields(changes) {
  return new Map(changes.filter(change => Object.hasOwn(change, 'before'))
    .map(({ field, before }) => [field, before]))
}

export function originalSeatingSummary(changes, students) {
  const previous = previousFields(changes)
  if (!previous.size) return ''
  const moves = changes.filter(change => change.field === 'seat')
  const unseated = moves.filter(move => move.before === null)
    .map(move => students.get(move.student.id)).filter(Boolean)
  return '小野修改前：' + [
    moves.length && `${moves.length} 位村民換了位置`,
    previous.has('rows') && `行數 ${previous.get('rows')}`,
    previous.has('cols') && `列數 ${previous.get('cols')}`,
    previous.has('view') && (previous.get('view') === 'student' ? '學生視角' : '老師視角'),
    (previous.has('objects') || previous.has('custom_objects')) && '物件擺放有改',
    unseated.length && '原本沒有座位：' + unseated.map(studentLabel).join('、'),
  ].filter(Boolean).join('、')
}

export function originalSeatingMarks(value, changes, students, only) {
  const prior = new Map()
  const moved = new Set()
  let { rows, cols } = value
  const positions = new Map(Object.entries(value.seats).filter(([position]) => isInside(value, position))
    .map(([position, id]) => [id, position]))
  for (const change of changes) {
    if (change.field !== 'seat' || !Object.hasOwn(change, 'before')) continue
    const student = students.get(change.student.id)
    if (!student || (only && !only.includes(student.id))) continue
    const current = positions.get(student.id) ?? null
    if (current === change.before) continue
    if (current !== null) moved.add(current)
    if (!isInside(largestSavedGrid, change.before)) continue
    prior.set(change.before, student)
    const [row, col] = change.before.split('_').map(Number)
    rows = Math.max(rows, row + 1)
    cols = Math.max(cols, col + 1)
  }
  return { prior, moved, rows, cols }
}

function restoreResult(value, blocked) {
  const conflicts = Object.entries(value.objects).filter(([position]) => Object.hasOwn(value.seats, position))
  if (!conflicts.length) return { value, blocked }

  const objects = { ...value.objects }
  for (const [position] of conflicts) delete objects[position]
  return { value: { ...value, objects }, blocked, blockedObjects: Object.fromEntries(conflicts) }
}

export function restoreOriginalSeating(value, changes, students) {
  const previous = previousFields(changes)
  if (!previous.size) return restoreResult(value, [])

  let next = value
  for (const field of ['rows', 'cols']) {
    if (previous.has(field)) next = resizeSeating(next, field, previous.get(field), students)
  }
  next = { ...next, objects: value.objects }
  for (const field of ['view', 'objects', 'custom_objects']) {
    if (previous.has(field)) next[field] = previous.get(field)
  }

  const moves = new Map(changes.filter(change => change.field === 'seat' &&
    Object.hasOwn(change, 'before') && students.has(change.student.id))
    .map(change => [change.student.id, change.before]))
  const allowed = new Set(moves.keys())
  // A blocked student stays seated and can block the next move in the chain.
  let pruned
  do {
    pruned = false
    for (const id of allowed) {
      const target = moves.get(id)
      if (target === null || next.seats[target] === id) continue
      const occupant = next.seats[target]
      if (!isInside(next, target) || Object.hasOwn(next.objects, target) || (occupant && !allowed.has(occupant))) {
        allowed.delete(id)
        pruned = true
      }
    }
  } while (pruned)

  const seats = Object.fromEntries(Object.entries(next.seats).filter(([, id]) => !allowed.has(id)))
  for (const id of allowed) {
    const target = moves.get(id)
    if (target !== null) seats[target] = id
  }
  return restoreResult({ ...next, seats }, [...moves.keys()].filter(id => !allowed.has(id)))
}
