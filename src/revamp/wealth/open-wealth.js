import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { createDeferredDialog } from '../ui/DeferredDialog.jsx'
import './wealth.css'

const loading = createElement('div', { className: 'ppt-wealth' },
  createElement('p', { className: 'ppt-wealth__status', role: 'status' }, '載入中'))
const wealthContent = createDeferredDialog(() => import('./Wealth.jsx'), () => import.meta.resolve('./Wealth.jsx'), loading)

export function openWealth({ returnFocus } = {}) {
  const { db, scope, login } = appStore.getState()
  if (!db || !scope || login?.accountId !== scope.accountId) return null

  const key = 'function:wealth'
  const existing = dialogStack.getStack().find(entry => entry.key === key)
  if (existing) return existing.id
  const id = openDialog({
    title: '財富榜', size: 'S', key, returnFocus,
    content: wealthContent({ db, scope }, () => dialogStack.requestClose(id)),
  })
  const stopApp = appStore.subscribe(() => {
    const current = appStore.getState()
    if (current.scope !== scope || current.db !== db || current.login?.accountId !== scope.accountId) closeDialog(id)
  })
  const stopDialogs = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    stopApp()
    stopDialogs()
  })
  return id
}
