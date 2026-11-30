import { createElement, lazy, Suspense } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { getLocalSessionState } from '../session/session.js'
import { watchSeatingRejections } from './seating-delivery.js'
import './seating.css'

const ConnectedSeating = lazy(() => import('./ConnectedSeating.jsx').then(module => ({ default: module.ConnectedSeating })))

watchSeatingRejections()

export function openSeating({ name, size }, { returnFocus } = {}) {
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
    title: name, size, key, returnFocus, variant: 'fullscreen',
    content: createElement(Suspense, { fallback: null }, createElement(ConnectedSeating, {
      db, scope, isActive: () => inClass() && present(),
      registerClose(handler) {
        requestClose = handler
        return () => { requestClose = undefined }
      },
    })),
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
