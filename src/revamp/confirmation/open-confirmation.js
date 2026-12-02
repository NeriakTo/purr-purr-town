import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import ConfirmationPanel from './ConfirmationPanel.jsx'

export function openConfirmation(returnFocus, source) {
  const { db, scope } = appStore.getState()
  if (!scope) return undefined
  const existing = dialogStack.getStack().find(entry => entry.key === 'to-confirm')
  if (existing) return existing.id
  const dialogId = () => id
  const id = openDialog({
    title: '待確認', size: 'M', key: 'to-confirm', closeLabel: '關閉視窗', returnFocus,
    content: createElement(ConfirmationPanel, { db, scope, source, dialogId }),
  })
  const stopScope = appStore.subscribe(() => {
    const current = appStore.getState()
    if (current.db !== db || current.scope !== scope || current.login?.accountId !== scope.accountId) dialogStack.closeTree(id)
  })
  const stopDialog = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    stopScope()
    stopDialog()
  })
  return id
}
