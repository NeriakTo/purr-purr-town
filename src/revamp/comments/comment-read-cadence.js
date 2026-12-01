export function createCommentReadCadence({ gas, request, getState, isVisible }) {
  const interval = gas ? 30_000 : 5_000
  const last = new Map()
  return {
    start(scope) {
      const key = JSON.stringify([scope.accountId, scope.classId])
      const timer = setInterval(() => {
        if (!isVisible()) return
        const current = getState(scope)
        if (current?.status !== 'idle' || current.pending) return
        const now = Date.now()
        if (now - (last.get(key) ?? -Infinity) < interval) return
        if (request(scope) !== false) last.set(key, now)
      }, interval)
      return () => clearInterval(timer)
    },
  }
}
