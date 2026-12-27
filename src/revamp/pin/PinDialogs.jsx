import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { PIN_PATTERN } from '../../../server/v2/auth/pin-format.js'
import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import { PIN_ALREADY_SET, readAttempts, readPinAccess, storeTeacherPin, tryPin, verifyPinResetPassword } from './pin-gate.js'
import { usePinState } from './use-pin-state.js'
import './pin.css'

const UNKNOWN = '請先連上網路再輸入 PIN。'
const SAVE_FAILED = '儲存 PIN 失敗，請稍後再試。'
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back']

const dialogExists = id => dialogStack.getStack().some(entry => entry.id === id)

export function PinChallenge({ db, scope, reason, access, attempts, isTop, active, accept, cancel, parent }) {
  const [state, setState] = useState(access.state)
  const [digits, setDigits] = useState('')
  const [error, setError] = useState('')
  const [until, setUntil] = useState(attempts?.lockedUntil ?? 0)
  const [now, setNow] = useState(Date.now)
  const [busy, setBusy] = useState(false)
  const challengeRef = useRef(null)
  const entered = useRef('')
  const checking = useRef(false)
  const remaining = Math.max(0, Math.ceil((until - now) / 1000))
  const disabled = state === 'unknown' || busy || remaining > 0

  useEffect(() => {
    let mounted = true
    async function sync() {
      try {
        const { state } = await readPinAccess(db, scope, { sync: true })
        if (!mounted) return
        setState(state)
        if (state === 'unset' || state === 'unlocked') accept()
      } catch {
        if (mounted) setState('unknown')
      }
    }
    function syncOnline() { void sync() }
    window.addEventListener('online', syncOnline)
    if (access.state === 'unknown') syncOnline()
    if (scope?.accountId && db) {
      readAttempts(db, scope.accountId).then(value => {
        if (mounted) { setNow(Date.now()); setUntil(value.lockedUntil) }
      }).catch(() => { if (mounted) setError('PIN 驗證失敗，請再試。') })
    }
    return () => {
      mounted = false
      window.removeEventListener('online', syncOnline)
    }
  }, [access.state, accept, db, scope])

  useEffect(() => {
    if (!remaining) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(timer)
  }, [remaining])

  useLayoutEffect(() => {
    if (!busy || !isTop()) return
    const panel = challengeRef.current?.closest('[role="alertdialog"]')
    if (!panel) return
    const focused = panel.ownerDocument.activeElement
    // 停用數字鍵會讓它失去焦點。把焦點留在小框內，讓重輸的按鍵能通過視窗防護。
    if (!panel.contains(focused) || focused.matches(':disabled')) panel.focus({ preventScroll: true })
  }, [busy, isTop])

  async function enter(value) {
    if (disabled || checking.current) return
    const current = entered.current
    const next = value === 'clear' ? '' : value === 'back' ? current.slice(0, -1) : current + value
    entered.current = next
    setDigits(next)
    setError('')
    if (next.length !== 4) return
    checking.current = true
    setBusy(true)
    try {
      const result = await tryPin(db, scope, next, active)
      if (result.kind === 'success') accept()
      else if (result.kind === 'wrong') {
        setNow(Date.now())
        setUntil(result.lockedUntil)
        setError(result.lockedUntil ? '' : 'PIN 不正確，請重輸')
      } else {
        setState((await readPinAccess(db, scope)).state)
      }
    } catch {
      setError('PIN 驗證失敗，請再試。')
    } finally {
      entered.current = ''
      checking.current = false
      setBusy(false)
      setDigits('')
    }
  }

  useEffect(() => {
    function handleKey(event) {
      if (!isTop() || event.altKey || event.ctrlKey || event.metaKey) return
      const key = event.key
      const value = /^[0-9]$/.test(key) ? key : key === 'Backspace' ? 'back' : key === 'Delete' ? 'clear' : null
      if (!value) return
      event.preventDefault()
      void enter(value)
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  })

  return <div ref={challengeRef} className="ppt-pin-challenge">
    <b>{reason}</b>
    <div className="ppt-pin-slots" aria-label={`已輸入 ${digits.length} 位`}>
      {Array.from({ length: 4 }, (_, index) => <span key={index} aria-hidden="true" data-filled={index < digits.length} />)}
    </div>
    <p className="ppt-pin-status" role="status">{state === 'unknown' ? UNKNOWN :
      remaining ? `請等 ${remaining} 秒再試` : error}</p>
    <div className="ppt-pin-keypad" aria-label="數字鍵盤">
      {KEYS.map(key => <button key={key} type="button" disabled={disabled} onClick={() => void enter(key)}
        aria-label={key === 'back' ? '退一位' : undefined}>
        {key === 'back' ? <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.8" aria-hidden="true"><path d="M9 5h12v14H9l-7-7zM12 9l6 6m0-6-6 6" /></svg> :
          key === 'clear' ? '清除' : key}
      </button>)}
    </div>
    <div className="ppt-pin-actions ppt-pin-actions--spread">
      <button type="button" className="ppt-pin-cancel" onClick={cancel}>取消</button>
      <button type="button" disabled={state === 'unknown' || checking.current}
        onClick={() => openReset({ db, scope, parent: parent(), onSaved: accept })}>忘記 PIN</button>
    </div>
  </div>
}

export function PinSettings({ db, scope, parent, reset = false, passcode, onSaved, onPasswordError }) {
  const state = usePinState()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const isSet = !reset && (state === 'locked' || state === 'unlocked')
  const active = () => dialogExists(parent())

  async function submit(event) {
    event.preventDefault()
    if (writing.current || state === 'unknown' && !reset) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const first = fields.get('new-pin')
    const repeat = fields.get('repeat-pin')
    if (first !== repeat) { setError('兩次 PIN 不相同'); return }
    if (!PIN_PATTERN.test(first)) { setError('請輸入四位數字'); return }
    writing.current = true
    setBusy(true)
    setError('')
    try {
      const result = await storeTeacherPin(db, scope, first, passcode, active)
      if (result.kind === 'already_set') {
        // 同步後鎖定會關閉設定視窗，提示須獨立保留。
        openDialog({ title: PIN_ALREADY_SET, variant: 'compact', look: true, parent: null })
        return
      }
      if (!active()) return
      if (result.kind === 'login_failed' && onPasswordError) onPasswordError()
      else if (result.kind !== 'success') setError(SAVE_FAILED)
      else {
        form.reset()
        setSaved(true)
        onSaved?.()
      }
    } catch {
      if (active()) setError(SAVE_FAILED)
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  return <section className="ppt-pin-settings">
    <div className="ppt-pin-form">
      <h3>{reset ? '重新設定 PIN' : isSet ? '四位數 PIN' : '設定四位數 PIN'}</h3>
      {isSet ? <div className="ppt-settings__pin-row">
        <p role="status" className="ppt-look-tag ppt-look-tag--mint">
          <AppearanceIcon><path d="M5 12.5l4.5 4.5L19 7.5"/></AppearanceIcon>
          {saved ? 'PIN 已儲存' : '已設定'}
        </p>
        <button type="button" className="ppt-look-btn" onClick={event => openReset({
          db, scope, returnFocus: event.currentTarget, parent: parent(), onSaved: () => setSaved(true),
        })}>重設 PIN</button>
      </div> : <form onSubmit={submit}>
        <label>四位數 PIN<input type="password" name="new-pin" inputMode="numeric" maxLength={4} autoComplete="new-password" /></label>
        <label>再輸入一次<input type="password" name="repeat-pin" inputMode="numeric" maxLength={4} autoComplete="new-password" /></label>
        <p role="status" className="ppt-pin-status">{error}</p>
        <button type="submit" className="ppt-pin-primary" disabled={busy}>儲存 PIN</button>
      </form>}
    </div>
  </section>
}

function openReset({ db, scope, parent, returnFocus, onSaved }) {
  const accountName = () => scope.teacherName ?? ''
  function password(error = '') {
    if (!dialogExists(parent)) return
    const id = openDialog({
      title: '重新登入', variant: 'compact', parent, returnFocus, initialFocus: '[name="account-pass"]',
      content: <form className="ppt-pin-password" onSubmit={async event => {
        event.preventDefault()
        const form = event.currentTarget
        const submit = form.querySelector('[type="submit"]')
        if (submit.disabled) return
        const passcode = new FormData(form).get('account-pass')
        const status = form.querySelector('[role="status"]')
        submit.disabled = true
        const result = await verifyPinResetPassword(db, scope, passcode).catch(() => ({ kind: 'storage_error' }))
        if (!dialogExists(id)) return
        submit.disabled = false
        if (result.kind !== 'success') {
          status.textContent = result.kind === 'login_failed' ? '帳號密碼不正確' : 'PIN 驗證失敗，請再試。'
          return
        }
        form.reset()
        closeDialog(id)
        next(passcode)
      }}>
        <label>帳號<input readOnly value={accountName()} /></label>
        <label>帳號密碼<input name="account-pass" type="password" autoComplete="current-password" /></label>
        <p className="ppt-pin-status" role="status">{error}</p>
        <div className="ppt-pin-actions">
          <button type="button" onClick={() => closeDialog(id)}>取消</button>
          <button type="submit" className="ppt-pin-primary">登入</button>
        </div>
      </form>,
    })
  }
  function next(passcode) {
    const id = openDialog({
      title: '村莊設定', size: 'L', parent, returnFocus,
      content: <PinSettings db={db} scope={scope} reset passcode={passcode} parent={() => id}
        onSaved={() => { closeDialog(id); onSaved() }}
        onPasswordError={() => { closeDialog(id); password('帳號密碼不正確') }} />,
    })
  }
  password()
}
