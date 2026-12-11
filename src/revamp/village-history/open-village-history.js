import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { activeOverviewClass } from '../task-overview/task-overview-data.js'
import VillageHistory from './VillageHistory.jsx'

export function openVillageHistory({ name, size }, { returnFocus } = {}) {
  const { db, scope, login } = appStore.getState()
  const isCurrent = () => activeOverviewClass(db, scope)
  if (!isCurrent()) return null
  const key = 'function:history'
  const existing = dialogStack.getStack().find(entry => entry.key === key)
  if (existing) return existing.id
  const present = () => dialogStack.getStack().some(entry => entry.id === id)
  const close = () => dialogStack.closeTree(id)
  const context = { db, scope, close, isActive: () => isCurrent() && present() }
  const id = openDialog({
    title: name, size, key, returnFocus, initialFocus: '.ppt-dialog__close',
    content: createElement(VillageHistory, { context }),
  })

  let timer
  let expiry = login.expiresAt
  function scheduleExpiry() {
    clearTimeout(timer)
    if (!isCurrent()) return close()
    expiry = appStore.getState().login.expiresAt
    timer = setTimeout(scheduleExpiry, Math.min(2_147_483_647, Math.max(1, Date.parse(expiry) - Date.now() + 1)))
  }
  const stopApp = appStore.subscribe(() => {
    if (!isCurrent()) close()
    else if (appStore.getState().login.expiresAt !== expiry) scheduleExpiry()
  })
  const stopDialogs = dialogStack.subscribe(() => {
    if (present()) return
    clearTimeout(timer)
    stopApp()
    stopDialogs()
  })
  scheduleExpiry()
  return id
}
