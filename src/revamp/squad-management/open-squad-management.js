import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { createDeferredDialog } from '../ui/DeferredDialog.jsx'
import './squad-management.css'

const fallback = createElement('div', { className: 'ppt-squad-management' },
  createElement('div', { className: 'ppt-squad-management__scroll' },
    createElement('p', { role: 'status' }, '載入中')))
const squadContent = createDeferredDialog(() => import('./SquadManagement.jsx'), () => import.meta.resolve('./SquadManagement.jsx'), fallback,
  module => module.ConnectedSquadManagement)

export function openSquadManagement({ returnFocus, backLabel, destination, originalText } = {}) {
  const { db, scope, login } = appStore.getState()
  if (!db || !scope || login?.accountId !== scope.accountId) return null

  const key = 'function:squads'
  const existing = dialogStack.getStack().find(entry => entry.key === key)
  if (existing) return existing.id

  function inCurrentClass() {
    const current = appStore.getState()
    return current.db === db && current.scope === scope && current.login?.accountId === scope.accountId
  }

  const close = () => dialogStack.closeTree(id)
  const isActive = () => inCurrentClass() && dialogStack.getStack().some(entry => entry.id === id)
  const id = openDialog({
    title: '小隊管理', size: 'L', key, returnFocus, backLabel,
    content: squadContent({ db, scope, close, isActive, destination, originalText }, () => dialogStack.requestClose(id)),
  })
  const stopApp = appStore.subscribe(() => {
    if (!inCurrentClass()) close()
  })
  const stopDialogs = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    stopApp()
    stopDialogs()
  })
  return id
}
