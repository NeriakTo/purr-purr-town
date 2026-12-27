import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { useAppState } from '../app/use-app.js'
import { PIN_ALREADY_SET, storeTeacherPin } from '../pin/pin-gate.js'
import AuthForm from '../teacher-entry/AuthForm.jsx'
import { useOnline } from '../teacher-entry/use-online.js'
import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import {
  checkStudentExit, commitStudentAccountExit, readExitAttempts, startStudentMode, STUDENT_STORAGE_ERROR,
} from './student-mode-session.js'
import { sameScope } from './student-mode-model.js'

const PIN_PATTERN = /^[0-9]{4}$/
const HANDOFF = '只防誤觸，請在看得到的地方交給學生，用完收回'
const SAVE_FAILED = '儲存 PIN 失敗，請稍後再試。'

function Actions({ close, submit, disabled, look }) {
  return <div className="ppt-entry-form-actions">
    <button type="button" className={`ppt-button${look ? ' ppt-look-btn' : ''}`} onClick={close}>取消</button>
    <button type="submit" className={`ppt-button ppt-entry-primary${look ? ' ppt-look-btn ppt-look-btn--primary' : ''}`}
      disabled={disabled}>{submit}</button>
  </div>
}

export function EntryDialog({ db, scope, expected, pin, signal, close }) {
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const reason = useClassWritePolicy()?.reason
  const initial = pin?.status === 'unset'
  const state = useAppState()
  useLayoutEffect(() => {
    if (!sameScope(state.scope, scope) || state.login?.accountId !== scope.accountId) close()
  }, [state.scope, state.login?.accountId, scope, close])

  async function submit(event) {
    event.preventDefault()
    if (reason || working.current || signal.aborted || !sameScope(appStore.getCurrentClass(), scope)) return
    if (!pin) { setError(STUDENT_STORAGE_ERROR); return }
    const fields = new FormData(event.currentTarget)
    const digits = fields.get('pin')
    if (initial && digits !== fields.get('repeat')) { setError('兩次 PIN 不相同'); return }
    if (initial && !PIN_PATTERN.test(digits)) { setError('請輸入四位數字'); return }
    working.current = true
    setBusy(true)
    setError(null)
    try {
      let activePin = pin
      if (initial) {
        const result = await storeTeacherPin(db, scope, digits, undefined, () => !signal.aborted && sameScope(appStore.getCurrentClass(), scope))
        if (signal.aborted) return
        if (result.kind === 'already_set') { setError(PIN_ALREADY_SET); return }
        if (result.kind !== 'success') { setError(SAVE_FAILED); return }
        activePin = result.pin
      }
      if (!await startStudentMode(db, scope, expected, activePin, signal) && !signal.aborted) {
        close()
      }
    } catch {
      if (!signal.aborted) setError(STUDENT_STORAGE_ERROR)
    } finally {
      working.current = false
      if (!signal.aborted) setBusy(false)
    }
  }

  return <form className="ppt-entry-form" onSubmit={submit} noValidate aria-busy={busy}>
    <p>{initial ? '退出學生點收要用這組密碼' : '退出要輸入老師密碼'}</p>
    {initial && <>
      <label>老師密碼<input name="pin" type="password" inputMode="numeric" maxLength={4} autoComplete="new-password" readOnly={busy || Boolean(reason)} /></label>
      <label>再輸入一次<input name="repeat" type="password" inputMode="numeric" maxLength={4} autoComplete="new-password" readOnly={busy || Boolean(reason)} /></label>
      <p>這台裝置開評語助手也會問這組密碼</p>
    </>}
    <p>{HANDOFF}</p>
    {(reason || error) && <p role="alert" className="ppt-entry-message">{reason || error}</p>}
    <Actions close={close} disabled={busy || Boolean(reason)} submit={initial ? '設好並進入' : '進入'} />
  </form>
}

export function ExitDialog({ mode, signal, close, id, onOpenAccount }) {
  const { db, dataVersion } = useAppState()
  const online = useOnline()
  const [deadline, setDeadline] = useState(null)
  const [now, setNow] = useState(Date.now)
  const [digits, setDigits] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000))
  const coolingDown = remaining > 0
  useEffect(() => {
    let live = true
    readExitAttempts(db, mode).then(
      attempts => { if (live) { setDeadline(attempts.until); setNow(Date.now()) } },
      () => { if (live) setError(STUDENT_STORAGE_ERROR) },
    )
    return () => { live = false }
  }, [db, mode, dataVersion])
  useEffect(() => {
    if (!coolingDown) return undefined
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(timer)
  }, [coolingDown])

  async function submit(event) {
    event.preventDefault()
    if (working.current || remaining || !PIN_PATTERN.test(digits)) return
    working.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await checkStudentExit(db, mode, digits, signal)
      if (signal.aborted) return
      if (result.kind === 'wrong' || result.kind === 'cooldown') {
        setDeadline(result.until)
        setNow(Date.now())
        setError(result.until ? null : '密碼不對，可以再試')
        setDigits('')
      } else if (result.kind === 'stale') setError(STUDENT_STORAGE_ERROR)
    } catch {
      if (!signal.aborted) setError(STUDENT_STORAGE_ERROR)
    } finally {
      working.current = false
      if (!signal.aborted) setBusy(false)
    }
  }

  const disabled = busy || remaining > 0 || deadline === null
  return <form className="ppt-entry-form ppt-student-exit" onSubmit={submit} noValidate aria-busy={busy}>
    <label className="ppt-look-field"><span className="ppt-look-field__label">老師密碼（4 位數）</span>
      <input className="ppt-look-input" name="pin" type="password" inputMode="numeric" maxLength={4} autoComplete="off"
      value={digits} onChange={event => setDigits(event.target.value)} disabled={disabled} /></label>
    {(remaining > 0 || error) && <p className="ppt-entry-message" role="alert">
      {remaining ? `連錯 5 次，請等 ${remaining} 秒再試` : error}
    </p>}
    <button className="ppt-button ppt-look-btn" type="button" disabled={!online || busy} title="忘記密碼時，用老師帳號登入後退出"
      onClick={event => onOpenAccount(event.currentTarget, id())}>
      <AppearanceIcon><circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5a7 7 0 0 1 14 0" /></AppearanceIcon>老師帳號退出
    </button>
    {!online && <p>連線後可以用老師帳號登入退出</p>}
    <Actions close={close} disabled={disabled || !PIN_PATTERN.test(digits)} submit="確認" look />
  </form>
}

export function AccountExitDialog({ login, mode, signal, close }) {
  return <>
    <p>帳號是這台裝置目前登入的那一個，不能改</p>
    <AuthForm expectedLogin={login} lifetime={signal} onCancel={close} onSuccess={close}
      commitModeExit={(tx, current, lifetime) => commitStudentAccountExit(tx, mode, current, lifetime)} />
  </>
}
