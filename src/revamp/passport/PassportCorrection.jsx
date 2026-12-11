import { useId, useLayoutEffect, useRef, useState } from 'react'
import { formatJournalDate } from '../journal/calendar-model.js'
import { isOpenCorrection, SET_CORRECTION_DUE } from '../ops/correction.definitions.js'
import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import { CANCEL, CONFIRM, UNDO } from './passport-correction.js'
import { digits } from './passbook-model.js'

const statusLabel = {
  confirmed: '訂正完成', required: '要訂正', returned: '待看', redo: '已退回', cancelled: '已取消這一輪。',
}
const savedLabel = {
  [CONFIRM]: '已標記訂正完成。', [CANCEL]: '已取消這一輪。', [UNDO]: '已改為要訂正。',
}

function CorrectionRow({ round, entry, destination, originalText, feedback, failed, disabled, onSave, onCancel, onConflict, onEditDue }) {
  const field = useId()
  const heading = useRef(null)
  const more = useRef(null)
  const menuItem = useRef(null)
  const [draft, setDraft] = useState(null)
  const [menu, setMenu] = useState(false)
  const status = round.projectedStatus
  const current = status === 'confirmed' ? 'confirmed' : 'required'
  const historical = status === 'cancelled' || status === 'redo'
  const locked = disabled || round.incomplete || Boolean(round.pending) || historical
  const selected = !locked && draft?.status === round.status && draft.rev === round.rev &&
    draft.basisRev === round.basisRev && draft.opId === round.original?.op_id ? draft.selected : current

  useLayoutEffect(() => {
    if (menu) menuItem.current?.focus()
  }, [menu])

  function save(event) {
    if (locked || selected === current) return
    onSave(round, { type: selected === 'confirmed' ? CONFIRM : UNDO }, event.currentTarget)
    setDraft(null)
  }

  return (
    <section className="ppt-passport-card ppt-passport-checkin ppt-passport-correction"
      data-correction-id={round.id} data-correction-status={status} data-correction-destination={destination || undefined}>
      <div className="ppt-passport-line ppt-passport-correction__head">
        <h4 tabIndex={-1} ref={heading}>{round.title} 第 {round.number} 輪</h4>
        {!locked && entry?.actions.includes(SET_CORRECTION_DUE) &&
          <button type="button" className="ppt-button" onClick={event => onEditDue(round, event.currentTarget)}>改期限</button>}
        {!locked && isOpenCorrection(status) &&
          <div className="ppt-passport-correction__more" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false)
          }}>
            <button type="button" className="ppt-button ppt-look-icon-btn" aria-label="更多" aria-expanded={menu} aria-haspopup="menu" ref={more}
              data-correction-more onClick={() => setMenu(value => !value)} onKeyDown={event => {
                if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
                event.preventDefault()
                setMenu(true)
              }}><AppearanceIcon><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></AppearanceIcon></button>
            {menu && <div role="menu">
              <button type="button" className="ppt-button" ref={menuItem} role="menuitem" onClick={() => {
                setMenu(false)
                onCancel(round, more.current, heading.current)
              }}>取消這一輪</button>
            </div>}
          </div>}
      </div>
      <p className="ppt-passport-line">期限 {entry?.dueOn ? formatJournalDate(entry.dueOn) : '未設定'}</p>
      {originalText && <p className="ppt-passport-line">{originalText}</p>}
      {status !== 'cancelled' && <>
        <p className="ppt-passport-line">
          訂正｜<span className="ppt-passport-checkin__status" data-status={status === 'confirmed' ? 'ok' : undefined}>
            {round.pending && status === 'confirmed' ? '已訂正' : statusLabel[status]}
          </span>
        </p>
        {!historical && <><label htmlFor={field}>改狀態</label>
        <select id={field} value={selected} disabled={locked} onChange={event => setDraft({
          selected: event.currentTarget.value, status: round.status, rev: round.rev, basisRev: round.basisRev,
          opId: round.original?.op_id,
        })}>
          <option value="confirmed">訂正完成</option>
          <option value="required">要訂正</option>
        </select>
        <button type="button" className="ppt-button ppt-button--primary"
          disabled={locked || selected === current} onClick={save}>儲存狀態</button></>}
      </>}
      <div role="status" className="ppt-passport-checkin__feedback">
        {round.pending ? <p>待送</p> : feedback?.outcome === 'committed' ?
          <>
            <p>{savedLabel[feedback.type]}</p>
            {feedback.refunds.map((amount, index) => amount !== 0 && <p className="ppt-passport-checkin__refund" key={index}>
              {amount < 0 ? '存摺沖回原加的' : '存摺沖回原扣的'} {digits(Math.abs(amount))} 分。
            </p>)}
          </> : (feedback?.failure || failed) ? <p>沒存成{feedback?.failure && '，' + feedback.failure}</p> :
            status === 'cancelled' && <p>{statusLabel.cancelled}</p>}
      </div>
      {failed && <button type="button" className="ppt-button"
        onClick={event => onConflict(failed, round, event.currentTarget)}>這一筆撤不了</button>}
    </section>
  )
}

export default function PassportCorrection({ rounds, feedback, conflicts, disabled, trackedRounds, destinationId, originalText, ...actions }) {
  if (!rounds.length) return null
  return (
    <section className="ppt-passport-corrections">
      <h3>訂正清單 <small>{rounds.length} 項</small></h3>
      {rounds.map(round => <CorrectionRow key={round.id} round={round} feedback={feedback.get(round.id)}
        entry={trackedRounds?.get(round.id)} destination={round.id === destinationId}
        originalText={round.id === destinationId ? originalText : undefined}
        failed={conflicts.get(round.id)} disabled={disabled} {...actions} />)}
    </section>
  )
}
