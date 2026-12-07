import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import ConnectedTaskOverview from './ConnectedTaskOverview.jsx'
import { activeOverviewClass } from './task-overview-data.js'

export function openTaskOverview({ name, size }, { returnFocus, backLabel, destinationTaskId } = {}) {
  const { db, scope, login } = appStore.getState()
  const isCurrent = () => activeOverviewClass(db, scope)
  if (!isCurrent()) return null
  const key = 'function:tasks'
  const existing = dialogStack.getStack().find(entry => entry.key === key)
  if (existing) return existing.id
  const present = () => dialogStack.getStack().some(entry => entry.id === id)
  const close = () => dialogStack.closeTree(id)
  const context = { db, scope, isActive: () => isCurrent() && present() }
  const id = openDialog({
    title: name, size, key, returnFocus, initialFocus: '.ppt-dialog__close', backLabel,
    content: createElement(ConnectedTaskOverview, { context, close, destinationTaskId }),
  })
  let timeout
  let expiry = login.expiresAt
  function check() {
    if (!isCurrent()) close()
    else if (appStore.getState().login.expiresAt !== expiry) scheduleExpiry()
  }
  function scheduleExpiry() {
    clearTimeout(timeout)
    if (!isCurrent()) return close()
    expiry = appStore.getState().login.expiresAt
    const expiresAt = Date.parse(expiry)
    timeout = setTimeout(scheduleExpiry, Math.min(2_147_483_647, Math.max(1, expiresAt - Date.now() + 1)))
  }
  scheduleExpiry()
  const stopApp = appStore.subscribe(check)
  const stopDialogs = dialogStack.subscribe(() => {
    if (present()) return
    clearTimeout(timeout)
    stopApp()
    stopDialogs()
  })
  return id
}
