import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useId, useRef, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { STATUS } from '../passport/passport-model.js'
import { digits, taipeiDate } from '../passport/passbook-model.js'
import { shownDate } from '../ui/date-text.js'
import { historyCandidates } from './history-model.js'
import './legacy-effect-question.css'

export default function LegacyEffectQuestion({ card, person, status, effect, scope, onAnswer, close }) {
  const policy = useClassWritePolicy(scope)
  const reason = policy?.reason ?? (scope && !policy ? '班級資料更新中，請稍候' : undefined)
  const id = useId()
  const [all, setAll] = useState(false)
  const [selected, setSelected] = useState(null)
  const [event, setEvent] = useState('')
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const candidates = historyCandidates(effect, card.published, all)
  const selectedCandidate = candidates.find(candidate => candidate.transaction_id === selected?.transaction_id)
  const link = Boolean(selectedCandidate)
  const needsEvent = link && person.status === 'makeup'
  const allowed = !reason && (selected?.none || link) && (!needsEvent || event)

  function choose(value) {
    setSelected(value)
    setEvent('')
  }

  function showAll(checked) {
    setAll(checked)
    if (!checked && selectedCandidate && !selectedCandidate.default_listed) choose(null)
  }

  async function submit(eventObject) {
    eventObject.preventDefault()
    if (!allowed || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    await onAnswer({
      resolution: link ? 'link' : 'none',
      ...(link ? { candidate: selectedCandidate } : {}),
      ...(needsEvent ? { event } : {}),
    })
    close()
  }

  return <form className="ppt-history-question" onSubmit={eventObject => void submit(eventObject)}>
    <p>{person.name} {card.title}：{STATUS[person.status]} → {STATUS[status]}</p>
    <fieldset>
      <legend>當時有沒有扣分？是哪一筆？</legend>
      <div className="ppt-history__candidates">
        {candidates.map(candidate => <label className="ppt-history__choice" key={candidate.transaction_id}>
          <input type="radio" name={id} checked={selectedCandidate === candidate} disabled={saving || Boolean(reason)}
            onChange={() => choose(candidate)} />
          <span className="ppt-history__choice-text">
            <time dateTime={taipeiDate(candidate.effective_at)}>{shownDate(taipeiDate(candidate.effective_at))}</time>
            {' '}{candidate.reason}
            {candidate.suggested && <small>轉換時推薦</small>}
          </span>
          <strong>{digits(candidate.effective_amount)}</strong>
        </label>)}
        <label className="ppt-history__choice">
          <input type="radio" name={id} checked={Boolean(selected?.none)} disabled={saving || Boolean(reason)}
            onChange={() => choose({ none: true })} />沒有扣分
        </label>
      </div>
    </fieldset>
    <label className="ppt-history__check">
      <input type="checkbox" checked={all} disabled={saving || Boolean(scope && reason)}
        onChange={eventObject => showAll(eventObject.target.checked)} />
      也列其他扣分
    </label>
    {needsEvent && <fieldset>
      <legend>原本是哪種扣分？</legend>
      <div className="ppt-history__event-options">
        {[['submission.late', '遲交扣分'], ['submission.missing', '缺交扣分']].map(([key, label]) =>
          <label className="ppt-history__choice" key={key}>
            <input type="radio" name={id + '-event'} checked={event === key} disabled={saving || Boolean(reason)} onChange={() => setEvent(key)} />
            {label}
          </label>)}
      </div>
    </fieldset>}
    {reason && <p role="status">{reason}</p>}
    <NestedActions>
      <NestedButton disabled={saving} onClick={close}>取消</NestedButton>
      <button type="submit" className="ppt-button ppt-nested-button--primary" disabled={!allowed || saving}>
        確定並改狀態
      </button>
    </NestedActions>
  </form>
}
