import { useSyncExternalStore } from 'react'

const listeners = new Set()
let preview = null
const snapshot = () => preview
const serverSnapshot = () => null

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBoardPreview(scope, date) {
  const current = useSyncExternalStore(subscribe, snapshot, serverSnapshot)
  return current?.scope === scope && current?.date === date ? current : null
}

export function setBoardPreview(next) {
  preview = next
  for (const listener of listeners) listener()
}
