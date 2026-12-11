import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { machineDate, useDeviceDate } from '../map/today.js'
import DateCalendar from './DateCalendar.jsx'
import { readDateText, shownDate } from './date-text.js'
import './date-field.css'

const DATE_ERROR = '請輸入有效日期。'
const COMPLETE_DATE = /^(?:\d{8}|\d{4}[/-]\d{2}[/-]\d{2})$/

export default function DateField({
  value: inputValue, onChange, icon = true, onInvalidChange, className = '', disabled,
  'aria-invalid': ariaInvalid, onInvalid, ...attributes
}) {
  const value = inputValue ?? ''
  const input = useRef(null)
  const wasInvalid = useRef(false)
  const pointerType = useRef('')
  const focusDay = useRef(false)
  const [text, setText] = useState(() => shownDate(value))
  const [previousValue, setPreviousValue] = useState(value)
  const [lastSent, setLastSent] = useState(value)
  const [invalid, setInvalid] = useState(false)
  const [showInvalid, setShowInvalid] = useState(false)
  const [month, setMonth] = useState('')
  const [calendarInput, setCalendarInput] = useState(null)
  const calendarId = React.useId()
  const today = machineDate(useDeviceDate())
  const open = Boolean(month) && !disabled

  if (value !== previousValue) {
    setPreviousValue(value)
    if (value !== lastSent) {
      setLastSent(value)
      setText(shownDate(value))
      setShowInvalid(false)
      setInvalid(false)
      if (open && value) setMonth(value.slice(0, 7))
    }
  }
  if (disabled && month) setMonth('')

  const validate = useCallback(nextInvalid => {
    if (wasInvalid.current === nextInvalid) return
    input.current?.setCustomValidity(nextInvalid ? DATE_ERROR : '')
    wasInvalid.current = nextInvalid
    onInvalidChange?.(nextInvalid)
  }, [onInvalidChange])

  useLayoutEffect(() => {
    validate(invalid)
  }, [invalid, validate])

  function write(next) {
    setLastSent(next)
    onChange(next)
  }

  function edit(event) {
    const raw = event.target.value
    const parsed = readDateText(raw)
    const next = parsed.value ?? ''
    setText(next && COMPLETE_DATE.test(raw.normalize('NFKC')) ? shownDate(next) : raw)
    const nextInvalid = parsed.kind === 'invalid'
    setInvalid(nextInvalid)
    validate(nextInvalid)
    setShowInvalid(false)
    if (open && next) setMonth(next.slice(0, 7))
    write(next)
  }

  function tidy() {
    const parsed = readDateText(text)
    if (parsed.kind === 'date') setText(shownDate(parsed.value))
    if (parsed.kind === 'empty') setText('')
    setShowInvalid(parsed.kind === 'invalid')
  }

  function showCalendar(moveFocus) {
    if (disabled) return
    focusDay.current = moveFocus
    if (open && moveFocus) {
      document.getElementById(calendarId)?.querySelector('[data-initial-day]')?.focus({ preventScroll: true })
      focusDay.current = false
    } else if (!open) {
      setCalendarInput(input.current)
      setMonth((value || today).slice(0, 7))
    }
  }

  const closeCalendar = useCallback((restoreFocus = false) => {
    setMonth('')
    if (restoreFocus) input.current?.focus({ preventScroll: true })
  }, [])

  function select(next) {
    setText(shownDate(next))
    setShowInvalid(false)
    setInvalid(false)
    validate(false)
    write(next)
    closeCalendar(true)
  }

  return <span className={icon ? 'ppt-date-field ppt-date-field--icon' : 'ppt-date-field'} data-date-field="">
    <input
      {...attributes}
      ref={input}
      type="text"
      className={['ppt-date-field__input', className].filter(Boolean).join(' ')}
      value={text}
      disabled={disabled}
      role="combobox"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? calendarId : undefined}
      aria-invalid={showInvalid || ariaInvalid}
      data-date-invalid={showInvalid || undefined}
      autoComplete="off"
      onChange={edit}
      onBlur={tidy}
      onInvalid={event => {
        if (wasInvalid.current) setShowInvalid(true)
        onInvalid?.(event)
      }}
      onPointerDown={event => {
        pointerType.current = event.pointerType
        if (event.pointerType && event.pointerType !== 'mouse') event.preventDefault()
      }}
      onClick={event => {
        const pointer = event.nativeEvent.pointerType || pointerType.current
        pointerType.current = ''
        if (pointer) showCalendar(pointer !== 'mouse')
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' || event.shiftKey || event.ctrlKey || event.metaKey) return
        event.preventDefault()
        showCalendar(true)
      }}
    />
    {icon && <svg className="ppt-date-field__icon" viewBox="0 0 24 24" aria-hidden="true"
      focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="5.5" width="16" height="14.5" rx="2.5" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
    </svg>}
    {open && <DateCalendar id={calendarId} input={calendarInput} month={month} today={today}
      selected={value} focusDay={focusDay} onMonth={setMonth} onClose={closeCalendar} onSelect={select} />}
  </span>
}
