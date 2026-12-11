import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useEffect, useRef, useState } from 'react'
import { useAppState } from '../app/use-app.js'
import { NestedActions } from '../nested/NestedActions.jsx'
import { CANCEL_CORRECTION, REDO_CORRECTION, SET_CORRECTION_DUE } from '../ops/correction.definitions.js'
import DateField from '../ui/DateField.jsx'
import { shownDate } from '../ui/date-text.js'
import { isCurrentCorrectionClass, correctionSendError, sendCorrectionBatch } from './work-correction.js'

const statusLabel = { returned: '已交回', confirmed: '訂正完成', required: '要訂正', redo: '已退回', cancelled: '已取消' }
const roundPersonLabel = entry =>
  `${entry.person.seat != null ? String(entry.person.seat).padStart(2, '0') + '\u3000' : ''}${entry.person.name}｜第 ${entry.round} 輪，${statusLabel[entry.status]}`

export function RoundForm({ scope, db, entry, title, action, close }) {
  const reason = useClassWritePolicy(scope)?.reason
  const locked = Boolean(reason)
  const [date, setDate] = useState(action === SET_CORRECTION_DUE ? entry.dueOn ?? '' : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const writing = useRef(false)
  const { scope: actualScope } = useAppState()
  const isCancel = action === CANCEL_CORRECTION
  const dateLabel = action === REDO_CORRECTION ? '下一輪期限（可空白）' : '期限（可空白）'
  useEffect(() => {
    if (actualScope !== scope) close()
  }, [actualScope, scope, close])

  async function submit(fields) {
    if (locked || writing.current || !isCurrentCorrectionClass(db, scope)) return
    writing.current = true
    setBusy(true)
    setError(null)
    const seen = { rev: entry.rev, status: entry.status, basisRev: entry.basisRev }
    const outcome = await sendCorrectionBatch(db, scope, [{ type: action, input: {
      correction_id: entry.id, seen, ...fields,
    } }], title)
    writing.current = false
    if (outcome.kind === 'created') {
      close(true)
    } else {
      setBusy(false)
      setError(correctionSendError(outcome))
    }
  }

  return <form className="ppt-correction-record ppt-correction-round-form" onSubmit={event => {
    event.preventDefault()
    if (!isCancel) void submit(action === REDO_CORRECTION ? { next_due_on: date || null } : { due_on: date || null })
  }}>
    {!isCancel && <>
      <p>{title}</p>
      <p>{roundPersonLabel(entry)}</p>
      <label>{dateLabel}
        <DateField value={date} disabled={busy || locked} onChange={setDate} icon={false}
          onInvalid={() => setError('請輸入有效日期。')} data-correction-date />
      </label>
    </>}
    {(reason || error) && <p role="alert" className="ppt-correction-error">{reason || error}</p>}
    <NestedActions>
      {action === SET_CORRECTION_DUE && <button type="button" className="ppt-button" disabled={busy || locked}
        onClick={() => setDate('')}>清空期限</button>}
      <button type="button" className="ppt-button" disabled={busy} data-correction-cancel onClick={() => close()}>取消</button>
      {isCancel ? [true, false].map(reverse_effects => <button key={String(reverse_effects)} type="button"
        className="ppt-button ppt-button--caution" disabled={busy || locked} onClick={() => void submit({ reverse_effects })}>
        {reverse_effects ? '退分' : '不退分'}
      </button>) : <button type="submit" className="ppt-button ppt-button--primary" disabled={busy || locked}>
        {action === REDO_CORRECTION ? '退回重訂' : '儲存變更'}
      </button>}
    </NestedActions>
  </form>
}

export function CorrectionRoundDestination({ entry, title }) {
  return <section className="ppt-correction-tracking">
    <h3 data-round-destination tabIndex={-1}>{title}</h3>
    <p>{roundPersonLabel(entry)}</p>
    {entry.dueOn && <p>{shownDate(entry.dueOn)}</p>}
  </section>
}
