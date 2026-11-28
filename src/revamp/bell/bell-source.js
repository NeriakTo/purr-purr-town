import { useSyncExternalStore } from 'react'

let snapshot = null
const listeners = new Set()

export function publishBell(next) {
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
