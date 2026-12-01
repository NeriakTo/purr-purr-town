import { useLayoutEffect } from 'react'
import { useAppState } from '../app/use-app.js'
import { sameLogin } from '../session/session.js'
import AuthForm from './AuthForm.jsx'

export default function Relogin({ expectedLogin, expectedScope, lifetime, close }) {
  const { login, scope } = useAppState()
  useLayoutEffect(() => {
    if (scope !== expectedScope || !sameLogin(login, expectedLogin)) close()
  }, [scope, login, expectedScope, expectedLogin, close])

  return <AuthForm expectedLogin={expectedLogin} lifetime={lifetime} onSuccess={close} onCancel={close} />
}
