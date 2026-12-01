import { useSyncExternalStore } from 'react'

function subscribeOnline(listener) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

const isOnline = () => navigator.onLine !== false
export const useOnline = () => useSyncExternalStore(subscribeOnline, isOnline, () => true)
