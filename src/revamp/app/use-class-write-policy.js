import { useEffect, useState, useSyncExternalStore } from 'react'
import { readClassWritePolicy } from '../storage/queue-storage.js'
import { appStore } from './app-store.js'

export function useClassWritePolicy(target) {
  const { db, scope, dataVersion } = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState)
  const [snapshot, setSnapshot] = useState(null)
  const matches = target && target.accountId === scope?.accountId && target.classId === scope?.classId &&
    (target.clearGeneration ?? 0) === (scope.clearGeneration ?? 0)
  const current = !target || matches ? scope : null

  useEffect(() => {
    if (!db || !current) return undefined
    let active = true
    const read = () => readClassWritePolicy(db, current).then(
      policy => { if (active) setSnapshot({ db, scope: current, policy }) },
      () => {},
    )
    void read()
    function foreground() {
      if (!document.hidden) void read()
    }
    document.addEventListener('visibilitychange', foreground)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [db, current, dataVersion])

  return current && snapshot && snapshot.db === db && snapshot.scope === current ? snapshot.policy : undefined
}
