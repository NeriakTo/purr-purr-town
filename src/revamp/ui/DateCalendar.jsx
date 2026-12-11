import { useLayoutEffect, useRef } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { calendarDays, shiftMonth, WEEKDAYS } from '../journal/calendar-model.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { nextFocusIndex } from './dialog-guards.js'

const GAP = 6
const EDGE = 8
const MIN_MONTH = '0001-01'
const MAX_MONTH = '9999-12'
const clip = value => /^(auto|scroll|hidden|clip)$/.test(value)
const clamp = (position, space, size) => Math.max(EDGE, Math.min(position, space - size - EDGE))

function visibleInput(input, rect, width, height) {
  let { left, right, top, bottom } = rect
  for (let parent = input.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent)
    if (!clip(overflowX) && !clip(overflowY)) continue
    const bounds = parent.getBoundingClientRect()
    if (clip(overflowX)) {
      left = Math.max(left, bounds.left)
      right = Math.min(right, bounds.right)
    }
    if (clip(overflowY)) {
      top = Math.max(top, bounds.top)
      bottom = Math.min(bottom, bounds.bottom)
    }
  }
  return Math.max(0, left) < Math.min(width, right) && Math.max(0, top) < Math.min(height, bottom)
}

function placeCalendar(input, calendar) {
  const { clientWidth: width, clientHeight: height } = document.documentElement
  const anchor = input.getBoundingClientRect()
  if (!visibleInput(input, anchor, width, height)) return false

  // 視窗遮罩與開窗動畫都可能改變固定定位的原點，直接量浮層的實際位置。
  const bounds = calendar.getBoundingClientRect()
  const below = anchor.bottom + GAP
  const above = anchor.top - bounds.height - GAP
  const top = below + bounds.height <= height - EDGE || above < EDGE ? below : above
  calendar.style.left = `${parseFloat(calendar.style.left) + clamp(anchor.left, width, bounds.width) - bounds.left}px`
  calendar.style.top = `${parseFloat(calendar.style.top) + clamp(top, height, bounds.height) - bounds.top}px`
  return true
}

function daysOf(month, today, selected) {
  // 9999 年 12 月的下一個月超出四位數年，使用相隔 400 年的同一組星期。
  if (month !== MAX_MONTH) return calendarDays(month, today, selected)
  return calendarDays('9599-12', '', '').map(day => {
    const date = day.adjacent && day.date.startsWith('9600') ? '' : day.date.replace(/^9599/, '9999')
    return { ...day, date, today: !day.adjacent && date === today, selected: !day.adjacent && date === selected }
  })
}

export default function DateCalendar({ id, input, month, today, selected, focusDay: focusDayRef, onMonth, onClose, onSelect }) {
  const layer = useRef(null)
  const panel = input.closest('[data-ppt-dialog]')
  const initialDay = [selected, today].find(date => date.startsWith(month)) ?? `${month}-01`
  const titleId = `${id}-month`
  const [year, monthNumber] = month.split('-')

  useLayoutEffect(() => {
    const calendar = layer.current
    const inside = target => target === input || calendar.contains(target)
    function place() {
      if (!placeCalendar(input, calendar)) onClose()
    }
    function outside(event) {
      if (!inside(event.target)) onClose()
    }
    function leave(event) {
      if (inside(event.target) && !inside(event.relatedTarget)) onClose()
    }
    function keys(event) {
      const fromInput = event.target === input
      const fromCalendar = calendar.contains(event.target)
      if (!fromInput && !fromCalendar) return
      if (event.key === 'Tab' && fromInput) {
        flushSync(() => onClose())
        return
      }
      if (event.key === 'Escape' || (fromInput && event.key === 'Enter')) {
        event.preventDefault()
        event.stopPropagation()
        onClose(true)
      } else if (event.key === 'Tab' && fromCalendar) {
        event.preventDefault()
        event.stopPropagation()
        const items = [...calendar.querySelectorAll('button:not([disabled])')]
        const index = nextFocusIndex(items.length, items.indexOf(document.activeElement), event.shiftKey)
        items[index]?.focus({ preventScroll: true })
      }
    }
    const observer = new ResizeObserver(place)
    observer.observe(input)
    observer.observe(calendar)
    window.addEventListener('resize', place, true)
    window.addEventListener('scroll', place, true)
    window.addEventListener('keydown', keys, true)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('focusin', outside, true)
    window.addEventListener('focusout', leave, true)
    panel?.addEventListener('animationend', place)
    place()
    if (focusDayRef.current) {
      focusDayRef.current = false
      calendar.querySelector('[data-initial-day]')?.focus({ preventScroll: true })
    }
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place, true)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('keydown', keys, true)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('focusin', outside, true)
      window.removeEventListener('focusout', leave, true)
      panel?.removeEventListener('animationend', place)
    }
  }, [input, onClose, panel, focusDayRef])

  return createPortal(
    <div ref={layer} id={id} role="dialog" aria-labelledby={titleId} tabIndex={-1}
      className="ppt-date-calendar" style={{ left: 0, top: 0 }}
      onMouseDown={event => {
        const pressed = event.target.closest('button')
        if (pressed && !pressed.disabled) pressed.focus({ preventScroll: true })
        // 焦點已由上面處理，避免瀏覽器的預設動作再讓它失焦。
        event.preventDefault()
      }}>
      <div className="ppt-date-calendar__header">
        <button type="button" aria-label="上個月" disabled={month === MIN_MONTH}
          onClick={() => onMonth(shiftMonth(month, -1))}><LineIcon name="chevL" /></button>
        <span id={titleId}>{`${year} 年 ${Number(monthNumber)} 月`}</span>
        <button type="button" aria-label="下個月" disabled={month === MAX_MONTH}
          onClick={() => onMonth(shiftMonth(month, 1))}><LineIcon name="chevR" /></button>
      </div>
      <div className="ppt-date-calendar__grid">
        {WEEKDAYS.map(day => <span key={day}>{day}</span>)}
        {daysOf(month, today, selected).map(day => (
          <button key={day.date || day.label} type="button" aria-label={day.label}
            aria-pressed={day.selected} data-day={day.date}
            disabled={!day.date || day.date.startsWith('0000-')}
            data-initial-day={day.date === initialDay || undefined}
            data-weekend={day.weekend || undefined} data-adjacent={day.adjacent || undefined}
            data-today={day.today || undefined} onClick={() => onSelect(day.date)}>
            <span>{day.number}</span>
          </button>
        ))}
      </div>
    </div>,
    panel ?? document.body,
  )
}
