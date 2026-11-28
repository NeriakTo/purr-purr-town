import { useSyncExternalStore } from 'react'

let snapshot = null
const listeners = new Set()
const seen = new Set()

export function publishBell(next, events = []) {
  const sameScope = next && snapshot && next.scope.accountId === snapshot.scope.accountId && next.scope.classId === snapshot.scope.classId
  if (!sameScope) seen.clear()
  if (next) {
    const rows = new Map(next.model.eventRows.map(row => [row.id, row]))
    const announcements = []
    for (const { id, rowId, baseline } of events) {
      const row = rows.get(rowId)
      if (!row || seen.has(id)) continue
      seen.add(id)
      if (!baseline) announcements.push({ id, text: row.text })
    }
    next = { ...next, announcements: announcements.length ? announcements : sameScope ? snapshot.announcements : [] }
  }
  snapshot = next
  for (const listener of listeners) listener()
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBellSource() {
  return useSyncExternalStore(subscribe, () => snapshot, () => null)
}
