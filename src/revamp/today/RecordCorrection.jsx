import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useRef, useState } from 'react'
import { recordCorrectionSeats } from '../correction/record-correction-seats.js'
import { correctionSendError, isCurrentCorrectionClass, sendCorrectionBatch } from '../correction/work-correction.js'
import { projectors } from '../ops/index.js'
import { useAssignmentRows } from '../read/use-assignment-rows.js'
import DateField from '../ui/DateField.jsx'
import LookChoice from '../ui/LookChoice.jsx'
import '../correction/correction.css'

const TASK_NOTICES = {
  voided: '這份作業已作廢，不能再記',
  missing: '找不到這份作業，不能再記',
}

export default function RecordCorrection({ card, db, scope, onClose }) {
  const reason = useClassWritePolicy(scope)?.reason
  const projected = useAssignmentRows(projectors)
  const [selected, setSelected] = useState(null)
  const [dueOn, setDueOn] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const writing = useRef(false)
  const current = !reason && isCurrentCorrectionClass(db, scope)
  const { seats, preselected, taskState } = recordCorrectionSeats(projected?.rows ?? [], card.taskId, current)
  const notice = reason || (projected && current && TASK_NOTICES[taskState]) || failure
  if (projected && current && taskState === 'open' && selected === null) setSelected(preselected)
  const selection = selected ?? preselected
  const selectable = seats.filter(person => person.eligible)
  const chosen = selectable.filter(person => selection.has(person.id))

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
    <form className="ppt-correction-record ppt-correction-entry" onSubmit={submit}>
      <div className="ppt-correction-entry__body ppt-look-scroll">
        <section className="ppt-correction-entry__panel">
          <div className="ppt-correction-entry__head">
            <b>{card.title}</b>
            <div className="ppt-correction-actions ppt-correction-bulk">
              <button type="button" className="ppt-button ppt-look-btn" disabled={busy || !selectable.length}
                onClick={() => selectSeats(false)}>全選</button>
              <button type="button" className="ppt-button ppt-look-btn" disabled={busy || !selectable.length}
                onClick={() => selectSeats(true)}>反向全選</button>
            </div>
          </div>
          <div className="ppt-correction-entry__picker">
            <div className="ppt-correction-seats" role="group" aria-label="要訂正的村民">
              {seats.map(person => (
                <LookChoice type="button" className={'ppt-button' + (person.eligible ? '' : ' ppt-correction-seat--off')} key={person.id}
                  aria-label={`${person.seat != null ? `${person.seat} 號 ` : ''}${person.name}${person.label ? '，' + person.label : ''}`}
                  aria-pressed={selection.has(person.id) && person.eligible} disabled={busy || !person.eligible}
                  onClick={() => toggle(person.id)}>
                  <span className="ppt-correction-seat__number">
                    {person.seat != null && String(person.seat).padStart(2, '0')}
                    {person.label && <span className={person.unsubmitted ? 'ppt-correction-seat__flag' : 'ppt-correction-seat__why'}>
                      {person.label}
                    </span>}
                  </span>
                  <span className="ppt-correction-seat__name">{person.name}</span>
                </LookChoice>
              ))}
            </div>
          </div>
        </section>
        <section className="ppt-correction-entry__panel ppt-correction-entry__fields">
          <label className="ppt-correction-entry__field">期限（選填）
            <DateField className="ppt-correction-entry__input" value={dueOn} onChange={setDueOn} disabled={busy || !current} />
          </label>
          <label className="ppt-correction-entry__field">備註（選填）
            <input className="ppt-correction-entry__input" value={note} onChange={event => setNote(event.target.value)} maxLength={100} disabled={busy || !current} />
          </label>
        </section>
      </div>
      <div className="ppt-correction-actions ppt-correction-entry__footer">
        {notice && <p role="alert" className="ppt-correction-error">{notice}</p>}
        <button type="button" className="ppt-button ppt-look-btn" onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" className="ppt-button ppt-button--primary ppt-look-btn ppt-look-btn--primary" disabled={busy || !chosen.length}>
          {chosen.length ? `送出 ${chosen.length} 人` : '送出'}
        </button>
      </div>
    </form>
  )
}
