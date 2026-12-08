import { useState } from 'react'
import { AppearanceIcon as LineIcon } from '../ui/AppearanceIcon.jsx'

const INVALID_DIMENSION = '行數與列數請輸入 1 到 12 的整數'

function SizeInput({ dimension, label, value, disabled, onSize, onProblem }) {
  const [editing, setEditing] = useState(null)
  function commit() {
    if (editing === null) return
    const number = Number(editing)
    if (!/^\d+$/.test(editing) || number < 1 || number > 12) {
      onProblem(INVALID_DIMENSION)
      return
    }
    onSize(dimension, number)
    onProblem('')
    setEditing(null)
  }
  return <input className="ppt-look-input ppt-look-input--center" type="number" min={1} max={12} step={1} inputMode="numeric" aria-label={label}
    value={editing ?? value} disabled={disabled} onChange={event => setEditing(event.target.value)}
    onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') commit() }} />
}

export function SeatingToolbar({ value, disabled, onSize, onView, onClear, onExport, onPrint, onProblem }) {
  return <>
    <div className="ppt-seating__dimensions">
      <span>行</span>
      <label><SizeInput dimension="rows" label="行數（1 到 12）" value={value.rows} {...{ disabled, onSize, onProblem }} /></label>
      <span className="ppt-seating__times">×</span><span>列</span>
      <label><SizeInput dimension="cols" label="列數（1 到 12）" value={value.cols} {...{ disabled, onSize, onProblem }} /></label>
    </div>
    <span className="ppt-seating__divider" />
    <div className="ppt-look-seg" role="group" aria-label="視角">
      {[['teacher', '老師視角'], ['student', '學生視角']].map(([view, label]) => <button
        key={view} type="button" className="ppt-look-seg__item ppt-seating__view"
        aria-label={view === value.view ? label : '切換為' + label} aria-pressed={view === value.view}
        tabIndex={view === value.view ? -1 : 0} onClick={view === value.view ? undefined : onView}>{label}</button>)}
    </div>
    <div className="ppt-seating__actions">
      <button type="button" className="ppt-look-btn ppt-look-btn--danger" onClick={onClear} disabled={disabled}>
        <LineIcon><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4"/></LineIcon>清空
      </button>
      <button type="button" className="ppt-look-btn" onClick={onExport}>
        <LineIcon><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></LineIcon>匯出
      </button>
      <button type="button" className="ppt-look-btn" onClick={onPrint}>
        <LineIcon><path d="M7 9V4.5h10V9"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7.5 14h9v6h-9z"/></LineIcon>列印
      </button>
    </div>
  </>
}
