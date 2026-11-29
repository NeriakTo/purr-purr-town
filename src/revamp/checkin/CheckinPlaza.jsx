import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useDialogStack } from '../app/use-app.js'
import Avatar from '../avatar/Avatar.jsx'
import { openVillagerPassport } from '../passport/open-passport.js'
import { PLAZA_ICON } from '../plaza/plaza-icons.js'
import Icon from '../ui/Icon.jsx'
import LineIcon from '../plaza/LineIcon.jsx'
import SquadFlag from '../plaza/SquadFlag.jsx'
import { MARKS, planCheckin, STATUSES } from './checkin-model.js'
import './checkin.css'

function CheckinCard({ person, mark, changed, disabled, onMark }) {
  const [text, icon] = STATUSES[mark ?? person.status]
  const proposal = person.status === 'pending' ? person.proposal : null
  const status = proposal && !mark ? `學生記${STATUSES[proposal][0]}` : text
  const label = [person.title, proposal && !mark ? '學生點收待確認' : null, status,
    proposal && mark ? '已取代' : null, changed ? '剛被改過' : null, person.queued ? '待送' : null].filter(Boolean).join('，')
  return (
    <div className="ppt-checkin-card" data-checkin-student={person.id} data-status={mark ?? person.status}
      data-marked={Boolean(mark)} data-locked={disabled} data-proposal={Boolean(proposal)} data-changed={Boolean(changed)}>
      <button type="button" className="ppt-button ppt-button--status ppt-checkin-card__mark" aria-label={label} aria-pressed={Boolean(mark)}
        aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onMark(person) }}>
        <span className="ppt-checkin-card__row">
          {person.seat != null && <span className="ppt-checkin-card__seat">{person.seat}</span>}
          <span className="ppt-checkin-card__status"><LineIcon name={proposal && !mark ? 'prop' : icon} />{status}</span>
        </span>
        {changed && <span className="ppt-checkin-card__tag">剛被改過</span>}
        {proposal && mark && <span className="ppt-checkin-card__tag">已取代</span>}
        {person.queued && <span className="ppt-checkin-card__queued"><LineIcon name="up" />待送</span>}
        <span className="ppt-checkin-card__name" title={person.name}>{person.name}</span>
      </button>
      <button type="button" className="ppt-button ppt-checkin-card__passport" aria-label={`${person.title}，護照`}
        onClick={event => openVillagerPassport({ studentId: person.id, title: person.title }, event.currentTarget)}>
        <Avatar value={person.avatar} size={40} />護照
      </button>
    </div>
  )
}

const areaName = (model, id) => id === null ? '待分配' : model.groups.get(id)?.name || `${id} 小隊`

function CheckinArea({ name, code, squad, people, draft, retained, disabled, toggle, onMark, collapse }) {
  const heading = useId()
  const included = !draft.excludedGroups.has(code)
  return (
    <section className="ppt-checkin-area" aria-labelledby={heading}>
      <div className="ppt-checkin-area__head">
        <h3 id={heading}>{squad && <SquadFlag flag={squad.flag} />}{name}</h3>
        {squad?.leaderName && <span className="ppt-checkin-area__leader">組長 {squad.leaderName}</span>}
        {squad && included && <div className="ppt-checkin-area__rate">
          <span className="ppt-plaza-bar" aria-hidden="true"><i className="ppt-plaza-bar__fill" style={{ width: `${squad.ratio * 100}%` }} /></span>
          <span>{squad.percent}%</span>
        </div>}
        {retained > 0 && <span className="ppt-checkin-area__retained">已標記 {retained} 人仍會送出</span>}
        <button type="button" role="switch" aria-checked={included} aria-label={`${name}，納入`}
          disabled={disabled} className="ppt-button ppt-checkin-area__toggle" onClick={() => toggle(code)}>納入</button>
      </div>
      <div className="ppt-checkin-grid">
        {people.map(person => {
          const mark = draft.marks.get(person.id)
          return <CheckinCard key={person.id} person={person} mark={mark} changed={draft.changes.has(person.id)}
            disabled={disabled || person.status !== 'pending' ||
              (!mark && (!included || (draft.choice === 'on_time' && person.proposal !== 'on_time')))}
            onMark={person => { collapse(); onMark(person) }} />
        })}
      </div>
    </section>
  )
}

function useFooterSpace(section, footer, hidden) {
  useLayoutEffect(() => {
    const root = section.current
    const bar = footer.current
    if (!root || !bar) return undefined
    const visual = window.visualViewport
    const column = root.closest('.ppt-work-col--plaza')
    function measure() {
      const rect = column?.getBoundingClientRect()
      if (rect) {
        root.style.setProperty('--checkin-footer-left', `${rect.left}px`)
        root.style.setProperty('--checkin-footer-right', `${document.documentElement.clientWidth - rect.right}px`)
      }
      const keyboard = visual && window.innerHeight - visual.height - visual.offsetTop > 120 && visual.scale === 1
      root.setAttribute('data-keyboard', String(Boolean(keyboard)))
      root.style.setProperty('--checkin-footer-space', `${hidden || keyboard ? 0 : bar.offsetHeight + 16}px`)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    if (column) observer.observe(column)
    visual?.addEventListener('resize', measure)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      observer.disconnect()
      visual?.removeEventListener('resize', measure)
      window.removeEventListener('resize', measure)
    }
  }, [section, footer, hidden])
}

function Summary({ plan, model }) {
  const missing = plan.marked.get('missing') ?? 0
  if (missing > 0) return <span>沒交 {missing} 人{model.penalty && `，扣 ${missing * model.penalty.amount}`}</span>
  return <span>待收 {plan.automatic} 人會記成準時</span>
}

function Details({ model, plan }) {
  return <>
    {model.penalty && plan.marked.has('missing') && <p>每人扣 {model.penalty.amount}</p>}
    {MARKS.slice(1).map(status => plan.marked.has(status) && <p key={status}>{STATUSES[status][0]} {plan.marked.get(status)} 人</p>)}
    <p>待收 {plan.automatic} 人記成準時</p>
    {plan.proposals > 0 && <p>{plan.proposals} 人等你確認</p>}
    {[...plan.retained].map(([id, count]) => <p key={id ?? ''}>{areaName(model, id)}不納入，已標記 {count} 人仍會送出</p>)}
  </>
}

function Footer({ controller, plan, disabled, expanded, setExpanded, footer, hidden }) {
  const { active, model, draft, review, busy, blocked, unavailable, notice } = controller
  const choiceName = useId()
  const detailId = useId()
  const reviewFocus = useRef(null)
  useLayoutEffect(() => {
    if (review && !hidden) reviewFocus.current?.focus()
  }, [review, hidden])
  const changed = [...draft.changes].filter(([id]) => !draft.marks.has(id)).map(([, change]) => change.after?.name ?? change.before?.name)
  const canDiscard = Boolean(active.saved.generation)
  const discardDisabled = busy || !canDiscard || active.stale?.code === 'CHECKIN_DRAFT_CHANGED'
  const voided = model.availability === 'voided'
  const choices = draft.choice === 'on_time' || model.people.some(person =>
    person.status === 'pending' && person.proposal === 'on_time') ? [...MARKS, 'on_time'] : MARKS
  return (
    <div ref={footer} className="ppt-checkin-footer" data-adopt={choices.length > MARKS.length} hidden={hidden}>
      {(notice || blocked || unavailable) && <p className="ppt-checkin-message" role="status">
        {notice || (blocked ? '這個班沒有建成，不能再記' : '這份作業的點收資料暫時讀不到。')}
      </p>}
      {voided ? <>
        <p>這份作業已作廢，草稿只能捨棄</p>
        <p>草稿裡標了 {draft.marks.size} 人，捨棄後不會送出任何東西</p>
        <button type="button" className="ppt-button ppt-button--caution" disabled={discardDisabled} onClick={controller.discard}>捨棄草稿</button>
      </> : <>
        <div className="ppt-checkin-footer__summary">
          <button type="button" className="ppt-button ppt-checkin-summary" aria-expanded={expanded} aria-controls={detailId}
            onClick={() => setExpanded(value => !value)}>
            <Summary plan={plan} model={model} /><LineIcon name="chevD" />
          </button>
          <div id={detailId} className="ppt-checkin-detail" hidden={!expanded}><Details model={model} plan={plan} /></div>
        </div>
        {review ? <>
          <div className="ppt-checkin-review" tabIndex={-1} ref={reviewFocus}>
            <p>{changed.length > 0
              ? `這 ${changed.length} 人（${changed.join('、')}）在你點收時被別處改過，這次不動他們`
              : '點收資料已更新，請核對。'}</p>
            <p>共送出 {plan.items.length} 人</p>
            <Details model={model} plan={plan} />
          </div>
          <button type="button" className="ppt-button ppt-checkin-button" disabled={busy} onClick={() => {
            controller.cancelReview()
            controller.heading.current?.focus()
          }}>返回點收</button>
        </> : <div className="ppt-checkin-choice" role="group" aria-labelledby={choiceName}>
          <span id={choiceName}>點一下記成</span>
          {choices.map(choice => <button key={choice} type="button" className="ppt-button ppt-button--status ppt-checkin-button" data-ppt-status={choice}
            disabled={disabled} aria-pressed={draft.choice === choice} onClick={() => controller.choose(choice)}>
            {STATUSES[choice][0]}
          </button>)}
        </div>}
        {canDiscard && (draft.marks.size > 0 || draft.excludedGroups.size > 0 || draft.changes.size > 0) &&
          <button type="button" className="ppt-button ppt-button--caution ppt-checkin-button ppt-checkin-discard" disabled={discardDisabled} onClick={controller.discard}>捨棄草稿</button>}
        <button type="button" className="ppt-button ppt-button--primary ppt-checkin-primary" disabled={disabled || plan.items.length === 0}
          onClick={() => { setExpanded(false); controller.complete(review) }}>{review ? '確定送出' : '完成點收'}</button>
      </>}
    </div>
  )
}

export default function CheckinPlaza({ controller }) {
  const { active, model, draft, blocked, unavailable, review, busy, section, heading, announcements } = controller
  const [expanded, setExpanded] = useState(false)
  const footer = useRef(null)
  const dialogs = useDialogStack()
  const hidden = dialogs.length > 0
  useFooterSpace(section, footer, hidden)
  useLayoutEffect(() => {
    if (!expanded) return undefined
    const collapse = () => setExpanded(false)
    window.addEventListener('scroll', collapse, true)
    return () => window.removeEventListener('scroll', collapse, true)
  }, [expanded])

  const plan = planCheckin(model, draft)
  const areas = new Map()
  for (const person of model.people) {
    if (!areas.has(person.groupId)) areas.set(person.groupId, [])
    areas.get(person.groupId).push(person)
  }
  const groups = [...areas.keys()].filter(code => code !== null).sort()
  if (areas.has(null)) groups.push(null)
  const disabled = blocked || unavailable || busy || Boolean(active.stale) || model.availability !== 'open'
  const scope = [...draft.excludedGroups].map(id => areaName(model, id))
  const [, month, day] = active.date.split('-').map(Number)
  return (
    <section className="ppt-checkin" ref={section} data-review={review}>
      <header className="ppt-checkin-head">
        <div className="ppt-checkin-head__identity">
          <span className="ppt-checkin-head__plaza"><Icon src={PLAZA_ICON.src} src2x={PLAZA_ICON.src2x} size={PLAZA_ICON.size} />村民廣場</span>
          <div><h2 ref={heading} tabIndex={-1}>點收：{model.title || active.title}</h2>
          <p>{model.availability === 'voided' ? '已作廢｜草稿只能捨棄' :
            `截止 ${month}/${day}｜範圍：${scope.length ? '全班（' + scope.join('、') + '不納入）' : '全班'}`}</p></div>
        </div>
        <button type="button" className="ppt-button ppt-checkin-button" disabled={busy} onClick={controller.leave}>離開</button>
      </header>
      {model.availability === 'open' && groups.map(code =>
        <CheckinArea key={code ?? ''} code={code} name={areaName(model, code)} squad={model.groups.get(code)} people={areas.get(code)} draft={draft}
          retained={plan.retained.get(code)} disabled={disabled} toggle={controller.toggle} onMark={controller.mark}
          collapse={() => setExpanded(false)} />)}
      <div className="ppt-checkin-live" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions">
        {announcements.map(({ id, text }) => <span key={id}>{text}</span>)}
      </div>
      <Footer controller={controller} plan={plan} disabled={disabled} expanded={expanded} setExpanded={setExpanded} footer={footer} hidden={hidden} />
    </section>
  )
}
