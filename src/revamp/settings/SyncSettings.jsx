import { useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { openConnectionDialog } from '../app/connection-dialog.js'
import { dialogStack } from '../app/dialog-stack.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { getLocalSessionState, logout, sameLogin } from '../session/session.js'
import { sameWorkspace } from '../session/login-identity.js'
import { useOnline } from '../teacher-entry/use-online.js'

export function SyncSettings() {
  const { db, login, syncInputs } = useAppState()
  const online = useOnline()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const inProgress = useRef(false)
  if (!login) return null

  const runtime = getSyncRuntime()
  const offline = !online || syncInputs.offline
  const expired = getLocalSessionState(login, Date.now()) === 'expired'
  const route = runtime?.getTransport()?.getRememberedRoute()?.via
  const status = expired ? '登入已到期' : offline ? '離線，登入仍有效' : '已登入'
  const connection = offline ? '尚未確認' : { direct: '直連', gas: '備援' }[route] ?? '尚未確認'
  const expires = new Date(login.expiresAt)
  const expiration = Number.isFinite(expires.valueOf()) ? expires.toLocaleString('zh-TW', { hour12: false }) : '—'

  async function handleLogout() {
    if (inProgress.current) return
    inProgress.current = true
    setPending(true)
    setFailed(false)
    const transport = runtime?.getLogoutTransport()
    void runtime?.stopAndWait()
    try {
      const completed = await logout({ db, transport }, { expected: login, onCommitted(current) {
        if (sameWorkspace(current, appStore.getState().login)) dialogStack.clear()
        appStore.finishLogout(current)
      } })
      if (!completed) {
        await appStore.notifyDataChanged()
        runtime?.resume()
      }
    } catch {
      if (sameLogin(appStore.getState().login, login)) {
        runtime?.resume()
        setFailed(true)
      }
    } finally {
      inProgress.current = false
      setPending(false)
    }
  }

  return <>
    <section className="ppt-settings__group">
      <h3>登入</h3>
      <dl>
        <dt>帳號</dt><dd>{login.teacherName}</dd>
        <dt>狀態</dt><dd>{status}</dd>
        <dt>到期時間</dt><dd>{expiration}</dd>
        <dt>目前連線</dt><dd>{connection}</dd>
      </dl>
      <button type="button" className="ppt-button" title="登出" disabled={pending} onClick={handleLogout}>
        {pending ? '登出中' : '登出'}
      </button>
      {failed && <p role="alert">這台裝置未完成登出，請再試一次</p>}
    </section>
    <section className="ppt-settings__group">
      <h3>連線與待送</h3>
      <p>動作會自動送出，不用手動上傳或拉取</p>
      <button type="button" className="ppt-button" title="開連線與待送面板"
        onClick={event => openConnectionDialog({ returnFocus: event.currentTarget })}>打開面板</button>
    </section>
  </>
}
