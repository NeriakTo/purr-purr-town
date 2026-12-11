import { useCallback } from 'react'

export function useSettingsHistoryDestination(destination) {
  const ref = useCallback(node => {
    if (!node || !destination) return
    const frame = requestAnimationFrame(() => {
      const control = destination.field && node.querySelector('[data-history-field="' + CSS.escape(destination.field) + '"]')
      const target = control?.matches(':not(:disabled)') ? control : node
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      target.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [destination])
  return destination ? { ref, tabIndex: -1, 'data-history-destination': true } : undefined
}
