import { useRef, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'

export default function RelayPassDialog({ save, close }) {
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  return <form onSubmit={async event => {
    event.preventDefault()
    if (saving.current) return
    const pass = new FormData(event.currentTarget).get('pass')
    if (typeof pass !== 'string' || !pass.trim()) return
    saving.current = true
    setBusy(true)
    setError(false)
    try {
      if (await save(pass.trim())) close()
      else setError(true)
    } catch {
      setError(true)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }}>
    <label>轉送通行碼<input name="pass" type="password" autoComplete="off" required disabled={busy} /></label>
    {error && <p role="alert">無法儲存轉送通行碼</p>}
    <NestedActions>
      <NestedButton disabled={busy} onClick={close}>取消</NestedButton>
      <button type="submit" className="ppt-button" disabled={busy}>輸入通行碼</button>
    </NestedActions>
  </form>
}
