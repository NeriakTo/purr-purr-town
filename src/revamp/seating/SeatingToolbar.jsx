import { useState } from 'react'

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
  return <input type="number" min={1} max={12} step={1} inputMode="numeric" aria-label={label}
    value={editing ?? value} disabled={disabled} onChange={event => setEditing(event.target.value)}
    onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') commit() }} />
}

export function SeatingToolbar({ value, disabled, onSize, onView, onClear, onExport, onPrint, onProblem }) {
  const studentView = value.view === 'student'
  return <>
    <div className="ppt-seating__dimensions">
      <SizeInput dimension="rows" label="行數（1 到 12）" value={value.rows} {...{ disabled, onSize, onProblem }} />
      <span>行 ×</span>
      <SizeInput dimension="cols" label="列數（1 到 12）" value={value.cols} {...{ disabled, onSize, onProblem }} />
      <span>列</span>
    </div>
    <button type="button" className="ppt-button ppt-seating__view"
      aria-label={studentView ? '切換為老師視角' : '切換為學生視角'} aria-pressed={studentView} onClick={onView}>
      {studentView ? '學生視角' : '老師視角'}
    </button>
    <div className="ppt-seating__actions">
      <button type="button" className="ppt-button ppt-button--caution" onClick={onClear} disabled={disabled}>清空</button>
      <button type="button" className="ppt-button" onClick={onExport}>匯出</button>
      <button type="button" className="ppt-button" onClick={onPrint}>列印</button>
    </div>
  </>
}
