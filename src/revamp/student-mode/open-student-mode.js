import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { readPinAccess } from '../pin/pin-gate.js'
import { sameLogin, withScopeLogin } from '../session/login-identity.js'
import { AccountExitDialog, EntryDialog, ExitDialog } from './StudentModeDialogs.jsx'
import { sameScope } from './student-mode-model.js'
import { readMode } from './student-mode-session.js'

function openStudentDialog({ key, title, opener, render, parent, initialFocus, look }) {
  if (dialogStack.getStack().some(entry => entry.key === key)) return
  const controller = new AbortController()
  const id = openDialog({
    key, title, variant: 'compact', parent, returnFocus: opener, initialFocus, look,
    content: render({ signal: controller.signal, close: () => closeDialog(id), id: () => id }),
  })
  const unsubscribe = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    controller.abort()
    unsubscribe()
  })
}

export async function openStudentEntry(opener) {
  const { db, scope, login } = appStore.getState()
  if (!db || !scope || scope.accountId !== login?.accountId) return
  let pin
  let expected
  try {
    const snapshot = await readMode(db)
    if (snapshot.record?.status === 'active' && snapshot.usable) return
    expected = snapshot.record
    const access = await readPinAccess(db, scope, { sync: true })
    pin = access.pin
  } catch {
    // 確認框使用既有本機儲存錯誤字句。
  }
  if (!opener.isConnected || !sameScope(scope, appStore.getCurrentClass()) ||
      !sameLogin(login, appStore.getState().login)) return
  openStudentDialog({
    key: 'student-mode-entry', title: pin?.status === 'unset' ? '先設一組老師密碼' : '進入學生點收？',
    opener, initialFocus: pin?.status === 'unset' ? '[name="pin"]' : undefined,
    render: life => createElement(EntryDialog, { db, scope: withScopeLogin({ ...scope }, login), expected, pin, ...life }),
  })
}

function openAccountExit({ mode, opener, parent }) {
  const { login } = appStore.getState()
  if (login?.accountId !== mode.accountId || navigator.onLine === false) return
  openStudentDialog({
    key: 'student-mode-account-exit', title: '用老師帳號登入退出',
    opener, parent, initialFocus: '[name="passcode"]',
    render: life => createElement(AccountExitDialog, { login, mode, ...life }),
  })
}

export function openStudentExit(mode, opener) {
  openStudentDialog({
    key: 'student-mode-pin-exit', title: '退出學生點收', opener, look: true,
    render: life => createElement(ExitDialog, {
      mode, ...life, onOpenAccount: (button, parent) => openAccountExit({ mode, opener: button, parent }),
    }),
  })
}
