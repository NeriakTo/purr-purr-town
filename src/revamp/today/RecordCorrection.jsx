import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useRef, useState } from 'react'
import { useProjectedRows } from '../app/use-app.js'
import { blockedCorrectionStudents, correctionRoster } from '../correction/correction-model.js'
import { correctionSendError, isCurrentCorrectionClass, sendCorrectionBatch } from '../correction/work-correction.js'
import { projectors } from '../ops/index.js'
import '../correction/correction.css'

export default function RecordCorrection({ card, db, scope, onClose }) {
  const reason = useClassWritePolicy(scope)?.reason
  const projected = useProjectedRows(projectors)
  const [selected, setSelected] = useState(new Set())
  const [dueOn, setDueOn] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const writing = useRef(false)
  const rows = projected?.rows ?? []
  const roster = correctionRoster(rows)
  const blocked = blockedCorrectionStudents(rows, card.taskId)
  const current = !reason && isCurrentCorrectionClass(db, scope)
  const eligible = person => current && ['enrolled', 'home_study'].includes(person.status) && !blocked.has(person.id)
  const selectable = roster.filter(eligible)
  const chosen = selectable.filter(person => selected.has(person.id))

  function toggle(id) {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectSeats(invert) {
    setSelected(previous => {
      const next = new Set(previous)
      for (const { id } of selectable) {
        if (invert && previous.has(id)) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (writing.current || !chosen.length) return
    writing.current = true
    setBusy(true)
    setFailure(null)
    const items = chosen.map(({ id }) => ({ type: 'correction.require', input: {
      task_id: card.taskId, student_id: id, due_on: dueOn || null, note: note || null,
    } }))
    try {
      const result = await sendCorrectionBatch(db, scope, items, card.title)
      if (result.kind === 'created') {
        if (isCurrentCorrectionClass(db, scope)) card.onCorrectionRecorded?.()
        onClose()
      } else setFailure(correctionSendError(result))
    } finally {
      setBusy(false)
      writing.current = false
    }
  }

  return (
    <form className="ppt-correction-record" onSubmit={submit}>
      <b>{card.title}</b>
      <div className="ppt-correction-actions ppt-correction-bulk">
        <button type="button" className="ppt-button" disabled={busy || !selectable.length}
          onClick={() => selectSeats(false)}>全選</button>
        <button type="button" className="ppt-button" disabled={busy || !selectable.length}
          onClick={() => selectSeats(true)}>反向全選</button>
      </div>
      <div className="ppt-correction-seats">
        {roster.map(person => (
          <button type="button" className="ppt-button" key={person.id} aria-label={`${person.seat} 號 ${person.name}`} title={person.name}
            aria-pressed={selected.has(person.id) && eligible(person)} disabled={busy || !eligible(person)}
            onClick={() => toggle(person.id)}>
            <span>{String(person.seat).padStart(2, '0')} {person.name}</span>
          </button>
        ))}
      </div>
      <label>期限（選填）<input type="date" value={dueOn} onChange={event => setDueOn(event.target.value)} disabled={busy || !current} /></label>
      <label>備註（選填）<input value={note} onChange={event => setNote(event.target.value)} maxLength={100} disabled={busy || !current} /></label>
      {(reason || failure) && <p role="alert" className="ppt-correction-error">{reason || failure}</p>}
      <div className="ppt-correction-actions">
        <button type="button" className="ppt-button" onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" className="ppt-button ppt-button--primary" disabled={busy || !chosen.length}>
          {chosen.length ? `送出 ${chosen.length} 人` : '送出'}
        </button>
      </div>
    </form>
  )
}
