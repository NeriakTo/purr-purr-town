import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import Relogin from './Relogin.jsx'

export function openTeacherRelogin(opener) {
  const { login, scope } = appStore.getState()
  if (!login || navigator.onLine === false || dialogStack.getStack().some(entry => entry.key === 'teacher-relogin')) return
  const controller = new AbortController()
  const close = () => {
    controller.abort()
    closeDialog(id)
  }
  const id = openDialog({
    title: '重新登入', key: 'teacher-relogin', variant: 'compact', returnFocus: opener,
    initialFocus: '[name="passcode"]', onRequestClose: close,
    content: createElement(Relogin, { expectedLogin: login, expectedScope: scope, lifetime: controller.signal, close }),
  })
}
