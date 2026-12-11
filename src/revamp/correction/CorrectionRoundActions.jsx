import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { actionNames, actionOrder, openCorrectionRoundForm } from './correction-round-dialogs.js'

export default function CorrectionRoundActions({ entry, title, db, scope }) {
  const reason = useClassWritePolicy(scope)?.reason
  const id = useId()
  const opener = useRef(null)
  const menu = useRef(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (open) menu.current?.querySelector('button')?.focus()
  }, [open])
  useEffect(() => {
    if (!open) return
    function outside(event) {
      if (!menu.current?.contains(event.target) && !opener.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  const actions = actionOrder.filter(action => entry.actions.includes(action))
  if (!actions.length && !entry.pendingAction) return null
  const visible = open && actions.length > 0
  const seatPrefix = entry.person.seat != null ? String(entry.person.seat).padStart(2, '0') + ' ' : ''
  const label = `更多，${seatPrefix}${entry.person.name}，${title}，第 ${entry.round} 輪`

  function navigate(event) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
      opener.current?.focus()
      setOpen(false)
      return
    }
    const items = [...menu.current.querySelectorAll('button')]
    const index = items.indexOf(document.activeElement)
    const next = { ArrowUp: (index + items.length - 1) % items.length,
      ArrowDown: (index + 1) % items.length, Home: 0, End: items.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    items[next].focus()
  }

  return <div className="ppt-correction-round-actions">
    <button ref={opener} id={id} type="button" className="ppt-button" aria-label={label}
      aria-haspopup="menu" aria-expanded={visible} disabled={!actions.length}
      onClick={() => setOpen(previous => !previous)} onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        setOpen(true)
      }}>更多</button>
    {visible && <div ref={menu} role="menu" aria-labelledby={id} onKeyDown={navigate}>
      {actions.map(action => <button key={action} type="button" role="menuitem" tabIndex={-1}
        className="ppt-button ppt-button--flat" aria-disabled={Boolean(reason)} onClick={() => {
          if (reason) return
          setOpen(false)
          openCorrectionRoundForm({ entry, title, action, db, scope, opener: opener.current })
        }}>{actionNames[action]}</button>)}
    </div>}
  </div>
}
