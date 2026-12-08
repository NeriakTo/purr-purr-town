import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import { useEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { useAppState } from '../app/use-app.js'
import { ensurePinUnlocked } from '../pin/ensure-pin.js'
import { sameWorkspace, withScopeLogin } from '../session/login-identity.js'
import { clearLocalClass, readLocalClassClear } from '../storage/queue-storage.js'

const CLEAR_LOCAL_CLASS = '清除此班級本地資料'
const unreadable = '無法讀取這個班的本機資料，請再試一次'
const updated = '未結案項目已更新，請重新核對'
const failed = '無法清除這個班在這台裝置的資料，請再試一次'
const titleOf = name => '清除' + name + '在這台裝置的資料？'

function sameAccess(left, right) {
  return sameWorkspace(left.login, right.login) && JSON.stringify(left.pin) === JSON.stringify(right.pin) &&
    JSON.stringify(left.permission) === JSON.stringify(right.permission)
}

function sameWarning(left, right) {
  return left.name === right.name && JSON.stringify(left.summary) === JSON.stringify(right.summary)
}

function ClearConfirmation({ db, scope, initial, id, isActive, busy, onCleared }) {
  const { dataVersion } = useAppState()
  const [snapshot, setSnapshot] = useState(initial)
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const current = useRef(initial)
  const close = () => dialogStack.close(id())

  useEffect(() => {
    let live = true
    if (busy.current) return undefined
    readLocalClassClear(db, scope).then(next => {
      if (!live || busy.current) return
      if (!next || !isActive() || !sameAccess(current.current, next)) {
        dialogStack.close(id())
      } else if (!sameWarning(current.current, next)) {
        current.current = next
        setSnapshot(next)
        setMessage(updated)
        dialogStack.setTitle(id(), titleOf(next.name))
      }
    }, () => { if (live && !busy.current) setMessage(unreadable) })
    return () => { live = false }
  }, [busy, dataVersion, db, id, isActive, scope])

  async function submit() {
    if (busy.current || !isActive()) return
    busy.current = true
    setSubmitting(true)
    setMessage('')
    try {
      const result = await clearLocalClass(db, scope, snapshot, isActive)
      if (result.kind === 'cleared') {
        onCleared()
        close()
      } else if (result.kind === 'stale') {
        close()
      } else {
        current.current = result.snapshot
        setSnapshot(result.snapshot)
        setMessage(updated)
        dialogStack.setTitle(id(), titleOf(result.snapshot.name))
      }
    } catch (error) {
      setMessage(error?.code === 'CLASS_NAME_UNAVAILABLE' ? unreadable : failed)
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  const { queue, attention, checkin, restore, other, total, forbidden } = snapshot.summary
  return <>
    <p>未結案 {total} 筆</p>
    {Boolean(total) && <ul>
      {queue > 0 && <li>待送 {queue} 筆</li>}
      {attention > 0 && <li>需要處理 {attention} 則</li>}
      {checkin > 0 && <li>點收草稿 {checkin} 份</li>}
      {restore > 0 && <li>待接續復原 {restore} 筆</li>}
      {other > 0 && <li>其他草稿 {other} 份</li>}
    </ul>}
    {forbidden && <p>這個班不屬於目前帳號。這次失去存取權，班級日後仍可能出現</p>}
    <p>{total ? '未結案的項目會永久清除，日後重新進班也不會補送' : '清除後無法復原'}</p>
    <p>已經送往伺服器的請求不會被取消</p>
    {message && <p role="alert">{message}</p>}
    <NestedActions>
      <NestedButton className="ppt-clear-cancel" disabled={submitting} onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={submitting} onClick={submit}>{submitting ? '清除中' : '清除'}</NestedButton>
    </NestedActions>
  </>
}

export function ClearLocalClassButton({ db, scope, name }) {
  const [error, setError] = useState('')
  const opening = useRef(false)
  const { login, scope: workspace } = useAppState()

  async function open(event) {
    if (opening.current) return
    opening.current = true
    const opener = event.currentTarget
    const target = withScopeLogin({ ...scope, ...(name && { unavailable: true }) }, login)
    const isActive = () => {
      const state = appStore.getState()
      return state.db === db && state.scope === workspace && sameWorkspace(login, state.login) && opener.isConnected
    }
    try {
      setError('')
      if (name && !await ensurePinUnlocked({
        db, scope: target, reason: CLEAR_LOCAL_CLASS, returnFocus: opener,
      })) return
      if (!isActive()) return
      const snapshot = await readLocalClassClear(db, target)
      if (!isActive()) return
      if (!snapshot) {
        setError(unreadable)
        return
      }
      const busy = { current: false }
      const id = openDialog({
        title: titleOf(snapshot.name), variant: 'compact', returnFocus: opener, initialFocus: '.ppt-clear-cancel',
        key: 'clear-local-class', onRequestClose: close => { if (!busy.current) close() },
        content: <ClearConfirmation db={db} scope={target} initial={snapshot} id={() => id} busy={busy}
          isActive={isActive} onCleared={() => appStore.finishClassClear(workspace)} />,
      })
    } catch {
      if (isActive()) setError(unreadable)
    } finally {
      opening.current = false
    }
  }

  return <>
    <button type="button" className={name ? "ppt-button" : "ppt-look-btn ppt-look-btn--danger"} aria-label={name && CLEAR_LOCAL_CLASS + '：' + name}
      onClick={open}>{!name && <AppearanceIcon><path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l.8 12.5h9.4L17.5 7M10.3 10.5v6M13.7 10.5v6"/></AppearanceIcon>}{CLEAR_LOCAL_CLASS}</button>
    {error && <p role="alert">{error}</p>}
  </>
}

export function ClearLocalClassSection({ db, scope }) {
  return <section className="ppt-settings__section ppt-settings__local">
    <h3>本機資料</h3>
    <ClearLocalClassButton db={db} scope={scope} />
  </section>
}
