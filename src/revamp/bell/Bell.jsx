import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { dialogStack } from '../app/dialog-stack.js'
import { BELL_TITLE, EMPTY_BELL_TEXT } from './bell-model.js'
import './bell.css'

function BellIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M11 3.2c-3.3 0-5.6 2.5-5.6 5.8v3.9l-1.8 2.9h14.8l-1.8-2.9V9c0-3.3-2.3-5.8-5.6-5.8z" strokeLinejoin="round" />
      <path d="M8.8 17.6a2.2 2.2 0 0 0 4.4 0" />
      <path d="M11 1.6v1.6" strokeLinecap="round" />
    </svg>
  )
}

export default function Bell({ model, onTarget, onOpenChange, onOutside, onTriggerBlur }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const trigger = useRef(null)
  const panel = useRef(null)
  const label = model.total ? `${BELL_TITLE}，${model.total} 件要處理` : `${BELL_TITLE}，${EMPTY_BELL_TEXT}`

  useLayoutEffect(() => {
    if (!open) return undefined
    const button = trigger.current
    const list = panel.current
    function place() {
      const right = button.getBoundingClientRect().left + list.offsetWidth
      const shift = Math.max(0, right - document.documentElement.clientWidth + 16)
      list.style.setProperty('--ppt-bell-shift', `-${shift}px`)
      const available = window.innerHeight - list.getBoundingClientRect().top - 8
      list.style.setProperty('--ppt-bell-available-height', `${Math.max(44, available)}px`)
    }
    const observer = new ResizeObserver(place)
    observer.observe(document.documentElement)
    observer.observe(button.closest('.ppt-band-card'))
    window.addEventListener('resize', place)
    place()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    function onOutside(event) {
      if (dialogStack.getStack().length) return
      if (!trigger.current.contains(event.target) && !panel.current.contains(event.target)) {
        setOpen(false)
        onOutside?.()
      }
    }
    function onEscape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || dialogStack.getStack().length) return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onOutside)
    window.addEventListener('keydown', onEscape)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      window.removeEventListener('keydown', onEscape)
    }
  }, [open, onOutside])

  return (
    <>
      <button type="button" ref={trigger} className="ppt-bell__trigger" aria-expanded={open} aria-controls={id}
        title={label} aria-label={label} onBlur={onTriggerBlur} onClick={() => {
          if (open) trigger.current?.focus({ preventScroll: true })
          setOpen(!open)
          onOpenChange?.(!open)
        }}>
        <BellIcon />
        {model.badge && <span className="ppt-bell__badge" aria-hidden="true">{model.badge}</span>}
      </button>
      <section ref={panel} id={id} role="region" className="ppt-bell__panel" aria-label={BELL_TITLE} hidden={!open}>
        {model.rows.length === 0 && <p className="ppt-bell__empty">{EMPTY_BELL_TEXT}</p>}
        {model.rows.map(row => (
          <div key={row.id} className="ppt-bell__row" data-ppt-bell-kind={row.kind}>
            <div className="ppt-bell__message">
              <span className="ppt-bell__text">{row.text}</span>
              {row.hint && <span className="ppt-bell__hint">{row.hint}</span>}
            </div>
            {row.action && (
              <button type="button" className="ppt-button ppt-bell__action" disabled={row.disabled} onClick={() => {
                setOpen(false)
                onTarget(row, trigger.current)
              }}>{row.action}</button>
            )}
          </div>
        ))}
      </section>
    </>
  )
}
