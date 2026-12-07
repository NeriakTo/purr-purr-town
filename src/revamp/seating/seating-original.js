import { isInside, studentLabel } from './seating-model.js'

export function originalSeatingSummary(changes, students) {
  if (!changes.some(change => Object.hasOwn(change, 'before'))) return ''
  const previous = new Map(changes.filter(change => Object.hasOwn(change, 'before'))
    .map(({ field, before }) => [field, before]))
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

export function originalSeatingMarks(value, changes, students) {
  const prior = new Map()
  const moved = new Set()
  let { rows, cols } = value
  const positions = new Map(Object.entries(value.seats).map(([position, id]) => [id, position]))
  for (const change of changes) {
    if (change.field !== 'seat' || !Object.hasOwn(change, 'before')) continue
    const student = students.get(change.student.id)
    if (!student) continue
    const position = positions.get(student.id)
    const current = isInside(value, position) ? position : null
    if (current === change.before) continue
    if (current !== null) moved.add(current)
    if (change.before === null) continue
    prior.set(change.before, student)
    const [row, col] = change.before.split('_').map(Number)
    rows = Math.max(rows, row + 1)
    cols = Math.max(cols, col + 1)
  }
  return { prior, moved, rows, cols }
}
