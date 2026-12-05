import { useId, useLayoutEffect, useRef } from 'react'

export default function AssignmentPicker({ roster, selectedIds, onChange, disabled }) {
  const label = useId()
  const root = useRef(null)
  const changeMode = useRef(null)
  const movedFocus = useRef(false)
  const partial = selectedIds !== null

  useLayoutEffect(() => {
    if (!movedFocus.current) return
    const firstSeat = partial && root.current?.querySelector('button[aria-pressed]:enabled')
    const target = firstSeat || changeMode.current
    target?.focus()
  }, [partial])

  function toggleMode() {
    movedFocus.current = true
    onChange(partial ? null : [])
  }

  function toggleSeat(id) {
    onChange(selectedIds.includes(id) ? selectedIds.filter(selected => selected !== id) : [...selectedIds, id])
  }

  return (
    <div ref={root} role="group" aria-labelledby={label} className="ppt-today-form__field">
      <span id={label} className="ppt-today-form__label">指派對象</span>
      <div className="ppt-assignment-picker__summary">
        <span className="ppt-today-form__value">{partial ? `選了 ${selectedIds.length} 人` : `全班 ${roster.length} 人`}</span>
        <button ref={changeMode} type="button" className="ppt-today-btn" onClick={toggleMode} disabled={disabled}
          title={partial ? undefined : '改成只指派部分學生'}>{partial ? '改回全班' : '選部分'}</button>
      </div>
      {partial && <div className="ppt-assignment-picker__seats">
        {roster.map(({ id, seat, name }) => (
          <button key={id} type="button" className="ppt-today-btn" onClick={() => toggleSeat(id)} disabled={disabled}
            title={name} aria-label={`${seat} 號 ${name}`} aria-pressed={selectedIds.includes(id)}>
            <span>{String(seat).padStart(2, '0')} {name}</span>
          </button>
        ))}
      </div>}
    </div>
  )
}
