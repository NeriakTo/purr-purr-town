import { createElement } from 'react'
import ConnectionPanel from '../attention/ConnectionPanel.jsx'
import { appStore } from './app-store.js'
import { dialogStack, openDialog } from './dialog-stack.js'

export const CONNECTION_DIALOG_TITLE = '連線與待送'

export function openConnectionDialog({ returnFocus } = {}) {
  const { db, login, scope } = appStore.getState()
  if (!scope || login?.accountId !== scope.accountId) return undefined
  const existing = dialogStack.getStack().find(entry => entry.key === 'connection')
  if (existing) return existing.id
  const id = openDialog({
    title: CONNECTION_DIALOG_TITLE, size: 'M', key: 'connection', returnFocus,
    content: createElement(ConnectionPanel, { scope, db }),
  })
  const unsubscribe = appStore.subscribe(() => {
    const current = appStore.getState()
    if (current.db !== db || current.scope !== scope || current.login?.accountId !== scope.accountId) dialogStack.closeTree(id)
  })
  const onClose = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    unsubscribe()
    onClose()
  })
  return id
}

export function openConnectionFrom(returnFocus) {
  return openConnectionDialog({ returnFocus })
}
