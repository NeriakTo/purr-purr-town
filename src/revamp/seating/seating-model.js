export const presetObjects = [
  { id: 'blackboard', label: '電腦', icon: '🖥️' },
  { id: 'podium', label: '講桌', icon: '📖' },
  { id: 'door', label: '門', icon: '🚪' },
  { id: 'window', label: '窗戶', icon: '🔲' },
  { id: 'trash', label: '垃圾桶', icon: '🗑️' },
  { id: 'broom', label: '掃具', icon: '🧹' },
  { id: 'bookshelf', label: '書櫃', icon: '📚' },
  { id: 'cabinet', label: '櫃子', icon: '🗄️' },
  { id: 'storage', label: '收納箱', icon: '📦' },
  { id: 'chair', label: '椅子', icon: '🪑' },
  { id: 'teacherdesk', label: '老師桌', icon: '📝' },
]

export const isInside = ({ rows, cols }, key) => {
  if (!/^(0|[1-9]\d*)_(0|[1-9]\d*)$/.test(key)) return false
  const [row, col] = key.split('_').map(Number)
  return row < rows && col < cols
}

export function normalizeSeating(value = {}) {
  const { rows = 6, cols = 8, view = 'teacher', seats = {}, objects = {}, custom_objects = [] } = value
  return { rows, cols, view, seats, objects, custom_objects }
}

export const seatingPayload = normalizeSeating
export const studentLabel = ({ seat, name }) => `${seat}號 ${name}`
export const releasedSeatNotice = student => {
  const name = student?.name?.trim()
  if (!name) return '1 個保留座位已讓出'
  return `${student.seat == null || student.seat === '' ? name : studentLabel(student)}的保留座位已讓出`
}
export const objectLabel = object => object?.label ?? object?.name ?? ''
export const overlappingObjectNames = (objects, catalog) =>
  Object.values(objects ?? {}).map(id => objectLabel(catalog.get(id)) || '物件')
export const overlappingObjectNotice = names =>
  `${names.length} 個物件沒有放在座位表上，原位置已有人：${names.join('、')}`

export function displayPositions({ rows, cols, view }) {
  const keys = Array.from({ length: rows * cols }, (_, index) => `${Math.floor(index / cols)}_${index % cols}`)
  return view === 'student' ? keys.reverse() : keys
}

export function waitingStudents(value, students, search) {
  const placed = new Set(Object.entries(value.seats).filter(([key]) => isInside(value, key)).map(([, id]) => id))
  const term = search.trim().toLocaleLowerCase()
  return [...students.values()].filter(student => !placed.has(student.id)
    && (String(student.seat).includes(term) || student.name.toLocaleLowerCase().includes(term)))
}

export function placeItem(value, item, key, students) {
  if (!item || !isInside(value, key)) return value
  const occupant = students.get(value.seats[key])
  if (item.object) {
    if (occupant) return value
    const seats = { ...value.seats }
    delete seats[key]
    return { ...value, seats, objects: { ...value.objects, [key]: item.object } }
  }
  if (!students.has(item.student) || value.objects[key] || item.from === key) return value
  const from = item.from
  if (from && value.seats[from] !== item.student) return value
  const seats = { ...value.seats, [key]: item.student }
  if (from) {
    if (occupant) seats[from] = occupant.id
    else delete seats[from]
  }
  const swappedOntoObject = from && occupant && Object.hasOwn(value.objects, from)
  if (swappedOntoObject || Object.hasOwn(value.objects, key)) {
    const objects = { ...value.objects }
    if (swappedOntoObject) delete objects[from]
    delete objects[key]
    return { ...value, seats, objects }
  }
  return { ...value, seats }
}

export function removeOverlappingObjects(value) {
  const conflicts = Object.entries(value.objects).filter(([position]) => Object.hasOwn(value.seats, position))
  if (!conflicts.length) return { value }

  const objects = { ...value.objects }
  for (const [position] of conflicts) delete objects[position]
  return { value: { ...value, objects }, blockedObjects: Object.fromEntries(conflicts) }
}

export function resizeSeating(value, dimension, size, students) {
  const next = { ...value, [dimension]: size }
  const keep = (key, hidden = false) => hidden || !isInside(value, key) || isInside(next, key)
  return removeOverlappingObjects({
    ...next,
    seats: Object.fromEntries(Object.entries(value.seats).filter(([key, id]) => keep(key, students && !students.has(id)))),
    objects: Object.fromEntries(Object.entries(value.objects).filter(([key]) => keep(key))),
  }).value
}

export function clearSeats(value, students) {
  return removeOverlappingObjects({
    ...value,
    seats: Object.fromEntries(Object.entries(value.seats).filter(([key, id]) => !isInside(value, key) || (students && !students.has(id)))),
    objects: Object.fromEntries(Object.entries(value.objects).filter(([key]) => !isInside(value, key))),
  }).value
}

export function removeCustomObject(value, id) {
  return {
    ...value,
    objects: Object.fromEntries(Object.entries(value.objects).filter(([key, object]) => object !== id || !isInside(value, key))),
    custom_objects: value.custom_objects.filter(object => object.id !== id),
  }
}

export function objectCatalog(value) {
  return new Map([...presetObjects, ...value.custom_objects].map(object => [object.id, object]))
}

export function cellContent(value, key, students, objects) {
  const student = students.get(value.seats[key])
  const object = objects.get(value.objects[key])
  return { student, object, text: student ? studentLabel(student) : objectLabel(object) || '空位' }
}
