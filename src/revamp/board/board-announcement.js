import { sameBoardScope } from './board-write.js'

export const ANNOUNCEMENT_COLORS = ['white', 'pale-blue', 'apricot', 'mint', 'cream', 'light-blue']
export const ANNOUNCEMENT_COLOR_NAMES = ['白', '淡藍', '杏', '薄荷', '米', '淺藍']

// 這些鍵只用來辨認舊資料，畫面仍由色票索引選擇樣式。
const legacyColors = new Map([
  ['FFF4B8', 4], ['FFE0E0', 2], ['DFF5E1', 3], ['E0ECFF', 1],
  ['F5E1FF', 5], ['FFECC7', 4], ['FFFFFF', 0],
])

export function announcementColor(value) {
  const index = ANNOUNCEMENT_COLORS.indexOf(value)
  if (index >= 0) return index
  if (typeof value !== 'string' || !value.startsWith('#')) return 0
  const hex = value.slice(1).toUpperCase()
  const color = hex.length === 3 ? [...hex].map(character => character.repeat(2)).join('') : hex
  return legacyColors.get(color) ?? 0
}

const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function readAnnouncements(scope, operations) {
  const first = new Map()
  const latest = new Map()
  for (const op of operations) {
    if (!sameBoardScope(scope, op) || !['announcement.save', 'announcement.remove'].includes(op.type)) continue
    const id = op.payload.announcement_id
    if (op.type === 'announcement.save' && v4.test(id) && (!first.has(id) || first.get(id) > op.class_seq)) {
      first.set(id, op.class_seq)
    }
    if (!latest.has(id) || latest.get(id).class_seq < op.class_seq) latest.set(id, op)
  }
  return { first, latest }
}

export function orderAnnouncements(notes, first) {
  // 沒有新增序號的確認列沿用本機鍵序。未確認的新列照投影的佇列順序接在尾端。
  const order = note => first.get(note.id) ?? (note.rev === null ? Infinity : 0)
  return notes.toSorted((left, right) => {
    const leftOrder = order(left)
    const rightOrder = order(right)
    return leftOrder === rightOrder ? 0 : leftOrder < rightOrder ? -1 : 1
  })
}

function confirmedAnnouncement(operation, row, latest) {
  if (!row || row.incomplete || !row.value) return false
  const { payload, type, op_id } = operation
  const removing = type === 'announcement.remove'
  if (row.value.removed !== removing) return false
  if (type === 'announcement.save' && (row.value.text !== payload.text ||
      (row.value.color ?? null) !== (payload.color ?? null) ||
      (row.value.rotation ?? null) !== (payload.rotation ?? null))) return false
  if (latest && (latest.op_id !== op_id || latest.type !== type)) return false
  return row.last_op_id === op_id || latest?.op_id === op_id
}

export function announcementActivity(latest, confirmed, readLatest) {
  const activity = []
  for (const { operation, pending, rejection } of latest.values()) {
    const { type, payload, op_id } = operation
    if (type !== 'announcement.save' && type !== 'announcement.remove') continue
    const id = payload.announcement_id
    const row = confirmed.get(id)
    const removing = type === 'announcement.remove'
    let kind
    if (pending) kind = removing ? 'removing' : operation.expect?.rev === 0 ? 'adding' : 'saving'
    else if (rejection) {
      kind = removing ? 'removeRejected' : !row?.value || row.value.removed ? 'addRejected' :
        rejection.receipt.code === 'STALE_STATE' ? 'conflict' : 'saveRejected'
    } else if (confirmedAnnouncement(operation, row, readLatest.get(id))) kind = removing ? 'removed' : 'saved'
    if (kind) activity.push({ id, kind, opId: op_id, text: row?.value?.text })
  }
  return activity
}
