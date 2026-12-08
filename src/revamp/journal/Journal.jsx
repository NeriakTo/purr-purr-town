import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import LineIcon from '../plaza/LineIcon.jsx'
import Icon from '../ui/Icon.jsx'
import { calendarDays, formatJournalDate, shiftMonth, WEEKDAYS } from './calendar-model.js'
import journalIcon from './icons/village-journal.png?no-inline'
import journalIcon2x from './icons/village-journal@2x.png?no-inline'
import { backToToday, showDay, useViewedDay } from './viewed-day.js'
import './journal.css'

function BackButton({ onClick }) {
  return <button type="button" className="ppt-look-btn" title="回到今天" onClick={onClick}>回到今天</button>
}

export default function Journal() {
  const { date, today } = useViewedDay()
  const [open, setOpen] = useState(false)
  const [browsedMonth, setBrowsedMonth] = useState(null)
  const calendarId = useId()
  const toggleRef = useRef(null)
  const calendarRef = useRef(null)
  const focusSelection = useRef(false)
  const month = browsedMonth ?? date.slice(0, 7)
  const [year, monthNumber] = month.split('-').map(Number)
  const isToday = date === today
  const toggleLabel = open ? '收起月曆' : '展開月曆'

  useEffect(() => backToToday, [])

  useLayoutEffect(() => {
    if (!focusSelection.current) return
    focusSelection.current = false
    calendarRef.current?.querySelector('button[aria-pressed="true"]')?.focus({ preventScroll: true })
  }, [date, month])

  function toggleCalendar() {
    setBrowsedMonth(null)
    setOpen(!open)
  }

  function select(day) {
    focusSelection.current = day.adjacent
    setBrowsedMonth(null)
    showDay(day.date)
  }

  function returnToToday(fromCalendar) {
    if (fromCalendar) focusSelection.current = true
    else toggleRef.current.focus({ preventScroll: true })
    setBrowsedMonth(null)
    backToToday()
  }

  return (
    <div className="ppt-journal ppt-look-panel">
      <div className="ppt-journal__title ppt-look-panel__head">
        <h2 className="ppt-look-panel__title"><Icon src={journalIcon} src2x={journalIcon2x} size={20} />村莊日誌</h2>
        <button
          type="button"
          ref={toggleRef}
          className="ppt-look-icon-btn ppt-journal__toggle"
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-expanded={open}
          aria-controls={open ? calendarId : undefined}
          onClick={toggleCalendar}
        >
          <LineIcon name="chevD" />
        </button>
      </div>
      <div className="ppt-journal__date">
        <time dateTime={date}>{formatJournalDate(date)}</time>
        {isToday ? <span className="ppt-journal__today ppt-look-tag ppt-look-tag--mint">今天</span> : <BackButton onClick={() => returnToToday(false)} />}
      </div>
      {open && (
        <div ref={calendarRef} id={calendarId} className="ppt-journal__calendar" role="dialog" aria-label="月曆">
          <div className="ppt-journal__month">
            <button type="button" className="ppt-look-icon-btn ppt-journal__button" aria-label="上個月" title="上個月" onClick={() => setBrowsedMonth(shiftMonth(month, -1))}>
              <LineIcon name="chevL" />
            </button>
            <span>{`${year} 年 ${monthNumber} 月`}</span>
            <button type="button" className="ppt-look-icon-btn ppt-journal__button" aria-label="下個月" title="下個月" onClick={() => setBrowsedMonth(shiftMonth(month, 1))}>
              <LineIcon name="chevR" />
            </button>
            {!isToday && <BackButton onClick={() => returnToToday(true)} />}
          </div>
          <div className="ppt-journal__grid">
            {WEEKDAYS.map(weekday => <span key={weekday}>{weekday}</span>)}
            {calendarDays(month, today, date).map(day => (
              <button
                key={day.date}
                type="button"
                className={day.today ? 'ppt-button' : 'ppt-button ppt-button--flat'}
                aria-label={day.label}
                aria-pressed={day.selected}
                title={day.label}
                data-date={day.date}
                data-weekend={day.weekend || undefined}
                data-adjacent={day.adjacent || undefined}
                data-today={day.today || undefined}
                onClick={() => select(day)}
              >
                {day.number}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
