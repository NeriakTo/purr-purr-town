import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { appStore, PAGES } from '../app/app-store.js'
import { useDialogStack } from '../app/use-app.js'
import { formatDeviceDate, machineDate } from '../map/today.js'

const listeners = new Set()
let destination = null
let pendingFocus = null
let stopWatching

const deviceToday = () => machineDate(formatDeviceDate(new Date()))

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function publish(next) {
  destination = next
  for (const listener of listeners) listener()
}

function clear(expected) {
  if (destination !== expected) return
  stopWatching?.()
  stopWatching = undefined
  pendingFocus = null
  publish(null)
}

export function openDutyHistoryDestination(scope, date, originalText, closeHistory) {
  if (date !== deviceToday() || appStore.getState().scope !== scope) return
  const request = { scope, date, originalText }
  stopWatching?.()
  stopWatching = appStore.subscribe(() => {
    const current = appStore.getState()
    if (current.page !== PAGES.work || current.scope !== scope) clear(request)
  })
  pendingFocus = request
  publish(request)
  appStore.navigateTo(PAGES.work)
  closeHistory()
}

export function useBoardHistoryDestination(scope, date, ready) {
  const request = useSyncExternalStore(subscribe, () => destination)
  const dialogsOpen = useDialogStack().length > 0
  const ref = useRef(null)
  const matches = request?.scope === scope && request?.date === date
  useLayoutEffect(() => {
    if (!request) return
    if (!matches) {
      clear(request)
      return
    }
    if (!ready || dialogsOpen || pendingFocus !== request) return
    // 視窗層在這次畫面更新先歸還焦點，值日卡畫出來才接手。
    const frame = requestAnimationFrame(() => {
      const card = ref.current
      if (!card || card.closest('[inert]') || pendingFocus !== request) return
      if (request.date !== deviceToday()) {
        clear(request)
        return
      }
      pendingFocus = null
      const control = card.querySelector('[data-history-field]:enabled')
      const target = control ?? card
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      target.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [dialogsOpen, matches, ready, request])

  return matches ? {
    originalText: request.originalText,
    cardProps: { ref, tabIndex: -1, 'data-history-destination': '' },
    complete: () => clear(request),
  } : null
}
