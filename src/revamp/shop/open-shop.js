import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { getLocalSessionState } from '../session/session.js'
import { activeShop } from './shop-data.js'
import Shop from './Shop.jsx'

export function openShop({ name, size }, { returnFocus } = {}) {
  const { db, scope, login } = appStore.getState()
  if (!activeShop(db, scope) || getLocalSessionState(login, Date.now()) !== 'valid') return null
  const key = 'function:shop'
  const existing = dialogStack.getStack().find(entry => entry.key === key)
  if (existing) return existing.id
  const id = openDialog({
    title: name, size, key, returnFocus,
    content: createElement(Shop, { context: { db, scope } }),
  })
  let expiry
  let timer
  function check() {
    const { login } = appStore.getState()
    if (!activeShop(db, scope) || getLocalSessionState(login, Date.now()) !== 'valid') {
      dialogStack.closeTree(id)
    } else if (expiry !== login.expiresAt) {
      expiry = login.expiresAt
      schedule()
    }
  }

  function schedule() {
    clearTimeout(timer)
    const delay = Math.max(1, Date.parse(expiry) - Date.now())
    timer = setTimeout(() => {
      check()
      if (dialogStack.getStack().some(entry => entry.id === id)) schedule()
    }, Math.min(2_147_483_647, delay))
  }

  const stopApp = appStore.subscribe(check)
  const stopDialog = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    clearTimeout(timer)
    stopApp()
    stopDialog()
  })
  check()
  return id
}
