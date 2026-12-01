import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { BUCKET_BUSY_MESSAGE, RATE_LIMITED_MESSAGE, login } from '../session/session.js'

const STORAGE_ERROR = '打不開這台裝置上的資料，請關掉其他呼嚕嚕小鎮分頁後重新整理'

const errorText = {
  bucket_busy: BUCKET_BUSY_MESSAGE,
  rate_limited: RATE_LIMITED_MESSAGE,
  unreachable: '目前連不上，請確認網路後再試',
  relay_pass_required: '備援連線需要通行碼，請聯絡維護者',
  stale_session: '登入狀態已變更，請重新操作',
  account_mismatch: '請用原老師帳號重新登入',
  storage_error: STORAGE_ERROR,
}

function message(kind, fixed) {
  if (kind === 'invalid_input') return fixed ? '請確認密碼後再試' : '請確認老師名稱和密碼後再試'
  if (kind === 'login_failed') return fixed ? '密碼不正確' : '老師名稱或密碼不正確'
  return errorText[kind] ?? '目前無法登入，請再試一次'
}

function subscribeOnline(listener) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

const isOnline = () => navigator.onLine !== false
export const useOnline = () => useSyncExternalStore(subscribeOnline, isOnline, () => true)

export default function AuthForm({ expectedLogin = null, lifetime, onSuccess, onCancel }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)
  const request = useRef(null)
  const online = useOnline()
  useLayoutEffect(() => () => request.current?.abort(), [])

  async function submit(event) {
    event.preventDefault()
    if (request.current) return
    const fields = new FormData(event.currentTarget)
    const name = expectedLogin?.teacherName ?? fields.get('name')?.trim()
    const passcode = fields.get('passcode')
    if (!name || !passcode) {
      setError('invalid_input')
      return
    }
    const context = getSyncRuntime()?.getRequestContext()
    if (!online || !context) {
      setError('unreachable')
      return
    }
    const controller = new AbortController()
    request.current = controller
    const signal = lifetime ? AbortSignal.any([lifetime, controller.signal]) : controller.signal
    setPending(true)
    setError(null)
    const result = await login(context, { name, passcode }, { expectedLogin, signal })
    request.current = null
    if (signal.aborted) return
    setPending(false)
    if (result.kind === 'success') onSuccess?.()
    else setError(result.kind)
  }

  return <form className="ppt-entry-form" onSubmit={submit} noValidate aria-busy={pending}>
    {expectedLogin ? <div className="ppt-entry-fixed-name"><span>老師名稱</span><strong>{expectedLogin.teacherName}</strong></div>
      : <label>老師名稱<input name="name" autoComplete="username" maxLength={50} readOnly={pending} /></label>}
    <label>密碼<input name="passcode" type="password" autoComplete="current-password" readOnly={pending} /></label>
    {error && <p className="ppt-entry-message" role="alert">{message(error, Boolean(expectedLogin))}</p>}
    <div className="ppt-entry-form-actions">
      {onCancel && <button type="button" className="ppt-button" onClick={onCancel}>取消</button>}
      <button type="submit" className="ppt-button ppt-entry-primary" disabled={pending || (Boolean(expectedLogin) && !online)}>
        {pending ? '登入中' : '登入'}
      </button>
    </div>
  </form>
}
