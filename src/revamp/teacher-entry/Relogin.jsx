import { useLayoutEffect } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { useAppState } from '../app/use-app.js'
import { sameLogin } from '../session/session.js'
import AuthForm from './AuthForm.jsx'

function Relogin({ expectedLogin, expectedScope, lifetime, close }) {
  const { login, scope } = useAppState()
  useLayoutEffect(() => {
    if (scope !== expectedScope || !sameLogin(login, expectedLogin)) close()
  }, [scope, login, expectedScope, expectedLogin, close])

  return <AuthForm expectedLogin={expectedLogin} lifetime={lifetime} onSuccess={close} onCancel={close} />
}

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
    content: <Relogin expectedLogin={login} expectedScope={scope} lifetime={controller.signal} close={close} />,
  })
}
