import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { getLocalSessionState } from '../session/session.js'
import { ConnectedSeating } from './ConnectedSeating.jsx'
import { watchSeatingRejections } from './seating-delivery.js'
import './seating.css'

watchSeatingRejections()

export function openSeating({ name, size }, { returnFocus, backLabel, originalChanges } = {}) {
  const { db, scope } = appStore.getState()
  const inClass = () => {
    const current = appStore.getState()
    return current.db === db && current.scope === scope && current.login?.accountId === scope?.accountId
      && getLocalSessionState(current.login, Date.now()) === 'valid'
  }
  if (!db || !scope || !inClass()) return null
  const key = 'function:seating'
  const existing = dialogStack.getStack().find(entry => entry.key === key)
  if (existing) return existing.id

  let requestClose
  const present = () => dialogStack.getStack().some(entry => entry.id === id)
  const id = openDialog({
    title: name, size, key, returnFocus, backLabel, variant: 'fullscreen',
    content: createElement(ConnectedSeating, {
      db, scope, originalChanges, isActive: () => inClass() && present(),
      registerClose(handler) {
        requestClose = handler
        return () => { requestClose = undefined }
      },
    }),
    onRequestClose(close, viaEscape) {
      if (inClass() && requestClose) requestClose(close, viaEscape)
      else close()
    },
  })
  const stopApp = appStore.subscribe(() => {
    if (!inClass()) dialogStack.closeTree(id)
  })
  const stopDialogs = dialogStack.subscribe(() => {
    if (present()) return
    stopApp()
    stopDialogs()
  })
  return id
}
