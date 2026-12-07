import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { CLASS_STATUS_OPERATION } from '../data/class-write-policy.js'
import { createOperation } from '../ops/index.js'
import { withScopeLogin } from '../session/login-identity.js'

const WAIT = '班級資料更新中，請稍候'
const CHANGED = '班級狀態已更新，請重新確認'

export default function ClassArchiveMenu({ db, login, item, focusHeading, refresh, archiveDestination }) {
  const { classId, clearGeneration, policy, archiveDisabled } = item
  const next = policy?.archived ? 'active' : 'archived'
  const label = next === 'active' ? '取消封存' : '封存這個班'
  const id = useId()
  const group = useRef(null)
  const trigger = useRef(null)
  const entry = useRef(null)
  const inFlight = useRef(false)
  const wasFocused = useRef(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const reason = archiveDisabled || (policy?.pending || policy?.targetOccupied || busy ? WAIT : '') ||
    (!policy?.rev || policy?.readRequired ? '班級狀態暫時讀不到' : '')
  const pending = policy?.pending
  const progress = pending && (pending.payload.status === 'active' ? '取消封存' : '封存') +
    (pending.status === 'sending' ? '送出中' : '待送')

  useLayoutEffect(() => {
    if (!archiveDestination) return
    const frame = requestAnimationFrame(() => trigger.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [archiveDestination])

  useLayoutEffect(() => {
    if (open) entry.current?.focus()
  }, [open])

  useLayoutEffect(() => () => {
    const button = trigger.current
    if (!wasFocused.current && !button?.closest('article')?.contains(document.activeElement)) return
    requestAnimationFrame(() => {
      if (!button?.isConnected && document.activeElement === document.body) focusHeading()
    })
  }, [focusHeading])

  useEffect(() => {
    if (!open) return undefined
    function outside(event) {
      const menu = group.current
      if (menu?.contains(event.target)) return
      const returnFocus = menu?.contains(document.activeElement)
      setOpen(false)
      if (returnFocus) requestAnimationFrame(() => {
        const focused = document.activeElement
        if (focused !== document.body && !focused?.contains(menu)) return
        if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
        else focusHeading()
      })
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [focusHeading, open])

  function keys(event) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault()
      trigger.current?.focus()
      setOpen(false)
    } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      if (!reason) entry.current?.focus()
    }
  }

  async function submit() {
    if (reason || inFlight.current) return
    inFlight.current = true
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
    setBusy(true)
    setProblem('')
    const scope = withScopeLogin({ accountId: login.accountId, classId, clearGeneration }, login)
    const runtime = getSyncRuntime()
    try {
      const result = await createOperation(db, scope, CLASS_STATUS_OPERATION, {
        class_id: classId, status: next, class_rev: policy.rev,
      }, runtime?.operationOptions ?? { randomUUID: () => crypto.randomUUID(), now: Date.now })
      if (result.kind === 'created') {
        appStore.notifyDataChanged()
        runtime?.wake()
      } else {
        const changed = result.code === 'CLASS_STATUS_CHANGED'
        setProblem(changed ? CHANGED : result.error?.message || (next === 'archived' ? '封存沒有送出' : '取消封存沒有送出'))
        appStore.notifyDataChanged()
        if (changed) refresh(scope)
      }
    } catch {
      setProblem(next === 'archived' ? '封存沒有送出' : '取消封存沒有送出')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <div ref={group} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) wasFocused.current = false
  }} onFocus={() => { wasFocused.current = true }}>
    <button ref={trigger} className="ppt-button" type="button" aria-haspopup="menu" aria-expanded={open}
      aria-label={`更多：${label}`} aria-controls={open ? id : undefined}
      aria-describedby={reason ? `${id}-reason` : undefined} onClick={() => setOpen(value => !value)}>更多</button>
    {open && <div role="menu" id={id} aria-label={label} onKeyDown={keys}>
      <button ref={entry} className="ppt-button" type="button" tabIndex={-1} role="menuitem" aria-disabled={Boolean(reason)}
        aria-describedby={reason ? `${id}-reason` : undefined} onClick={() => void submit()}>{label}</button>
    </div>}
    {reason && <p id={`${id}-reason`}>{reason}</p>}
    <p role="status" hidden={!progress}>{progress}</p>
    {problem && <p role="alert">{problem}</p>}
  </div>
}
