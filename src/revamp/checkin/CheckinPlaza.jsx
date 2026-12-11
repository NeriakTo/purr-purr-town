import { useId, useLayoutEffect, useRef } from 'react'
import { useDialogStack } from '../app/use-app.js'
import Avatar from '../avatar/Avatar.jsx'
import { openVillagerPassport } from '../passport/open-passport.js'
import { HOME_STUDY_ICON, PLAZA_ICON } from '../plaza/plaza-icons.js'
import { ALL_ASSIGNED } from '../read/task-assignments.js'
import Icon from '../ui/Icon.jsx'
import LookChoice from '../ui/LookChoice.jsx'
import LineIcon from '../plaza/LineIcon.jsx'
import SquadFlag from '../plaza/SquadFlag.jsx'
import { checkinDeductionText, MARKS, planCheckin, STATUSES } from './checkin-model.js'
import './checkin.css'

function CheckinCard({ person, taskId, mark, changed, disabled, onMark }) {
  const [statusText, icon] = STATUSES[mark ?? person.status]
  const homeStudy = person.homeStudy && person.status === 'unavailable'
  const text = homeStudy ? '在家自學' : statusText
  const unmarked = !mark && person.status === 'pending'
  const label = [person.title, text, changed ? '剛被改過' : null, person.queued ? '待送' : null].filter(Boolean).join('，')
  return (
    <div className="ppt-checkin-card" data-checkin-student={person.id} data-status={mark ?? person.status}
      data-marked={Boolean(mark)} data-locked={disabled} data-changed={Boolean(changed)} data-home-study={homeStudy || undefined}>
      <button type="button" className="ppt-button ppt-button--status ppt-checkin-card__mark" aria-label={label} aria-pressed={Boolean(mark)}
        aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onMark(person) }}>
        <span className="ppt-checkin-card__row">
          {person.seat != null && <span className="ppt-checkin-card__seat">{String(person.seat).padStart(2, '0')}</span>}
          <span className="ppt-checkin-card__status">
            <span className="ppt-checkin-card__dot">{homeStudy
              ? <Icon src={HOME_STUDY_ICON.src} src2x={HOME_STUDY_ICON.src2x} size={HOME_STUDY_ICON.size} />
              : <LineIcon name={icon} />}</span>
            {!unmarked && <span className="ppt-checkin-card__status-text">{text}</span>}
          </span>
        </span>
        {changed && <span className="ppt-checkin-card__tag">剛被改過</span>}
        {person.queued && <span className="ppt-checkin-card__queued"><LineIcon name="up" />待送</span>}
        <span className="ppt-checkin-card__name" title={person.name}>{person.name}</span>
      </button>
      <button type="button" className="ppt-button ppt-checkin-card__passport" aria-label={`${person.title}，護照`}
        onClick={event => openVillagerPassport({ studentId: person.id, title: person.title }, event.currentTarget, { taskId })}>
        <Avatar value={person.avatar} size={40} displaySize={32} />護照
      </button>
    </div>
  )
}

const areaName = (model, id) => id === null ? '待分配' : model.groups.get(id)?.name || `${id} 小隊`

function CheckinArea({ name, code, squad, people, taskId, draft, disabled, onMark }) {
  const heading = useId()
  const included = !draft.excludedGroups.has(code)
  return (
    <section className={`ppt-checkin-area${code === null ? ' ppt-checkin-area--unassigned' : ''}`} aria-labelledby={heading}
      style={squad ? { '--flag': `var(--ppt-flag-${squad.flag})` } : undefined}>
      <div className="ppt-checkin-area__head">
        <h3 id={heading}>{squad && <SquadFlag flag={squad.flag} />}{name}</h3>
        {squad?.leaderName && <span className="ppt-checkin-area__leader">組長 {squad.leaderName}</span>}
        {squad && included && <div className="ppt-checkin-area__rate">
          <span className="ppt-plaza-bar" aria-hidden="true"><i className="ppt-plaza-bar__fill" style={{ width: `${squad.ratio * 100}%` }} /></span>
          <span>{squad.percent}%</span>
        </div>}
      </div>
      <div className="ppt-checkin-grid">
        {people.map(person => {
          const mark = draft.marks.get(person.id)
          return <CheckinCard key={person.id} person={person} taskId={taskId} mark={mark} changed={draft.changes.has(person.id)}
            disabled={disabled || person.status !== 'pending' ||
              person.queued || (!mark && (!included || draft.changes.has(person.id)))}
            onMark={onMark} />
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

function Footer({ controller, plan, disabled, footer, hidden }) {
  const { active, model, draft, busy, blocked, writeReason, unavailable, notice } = controller
  const discardDisabled = busy || !active.saved.generation || active.stale?.code === 'CHECKIN_DRAFT_CHANGED'
  const deduction = checkinDeductionText(model, plan)
  return (
    <div ref={footer} className="ppt-checkin-footer" hidden={hidden}>
      {(notice || blocked || unavailable) && <p className="ppt-checkin-message" role="status">
        {notice || writeReason || (blocked ? '這個班沒有建成，不能再記' : '這份作業的點收資料暫時讀不到。')}
      </p>}
      {model.availability === 'voided' ? <>
        <p>這份作業已作廢，草稿只能捨棄</p>
        <p>草稿裡標了 {draft.marks.size} 人，捨棄後不會送出任何東西</p>
        <button type="button" className="ppt-button ppt-button--caution ppt-look-btn ppt-look-btn--danger" disabled={discardDisabled} onClick={controller.discard}>捨棄草稿</button>
      </> : <>
        <div className="ppt-checkin-footer__summary">
          <p><strong>{model.title || active.title}</strong>｜已標 {draft.marks.size} 人</p>
          <p>其餘 <b>{plan.automatic}</b> 人會記準時
            {deduction && <span>{deduction}</span>}
          </p>
        </div>
        <div className="ppt-checkin-controls">
          <div className="ppt-checkin-choice" role="group" aria-label="點一下記成">
            <span>點一下記成</span>
            {MARKS.map(choice => <LookChoice key={choice} type="button" className="ppt-button ppt-button--status" data-ppt-status={choice}
              disabled={disabled} aria-pressed={draft.choice === choice} onClick={() => controller.choose(choice)}>
              <LineIcon name={STATUSES[choice][1]} />{STATUSES[choice][0]}
            </LookChoice>)}
          </div>
          <button type="button" className="ppt-button ppt-button--primary ppt-look-btn ppt-look-btn--primary" disabled={disabled} onClick={controller.complete}>
            <LineIcon name="ok" />完成點收
          </button>
        </div>
      </>}
    </div>
  )
}

export default function CheckinPlaza({ controller }) {
  const { active, model, draft, blocked, unavailable, busy, section, heading, announcements } = controller
  const footer = useRef(null)
  const dialogs = useDialogStack()
  const hidden = dialogs.length > 0
  useFooterSpace(section, footer, hidden)
  const plan = planCheckin(model, draft)
  const areas = new Map()
  for (const person of model.people) {
    if (!areas.has(person.groupId)) areas.set(person.groupId, [])
    areas.get(person.groupId).push(person)
  }
  const groups = [...areas.keys()].filter(code => code !== null).sort()
  if (areas.has(null)) groups.push(null)
  const disabled = blocked || unavailable || busy || Boolean(active.stale) || model.availability !== 'open'
  const [, month, day] = active.date.split('-').map(Number)
  return (
    <section className="ppt-checkin ppt-look-panel" ref={section}>
      <header className="ppt-checkin-head">
        <div className="ppt-checkin-head__identity">
          <span className="ppt-checkin-head__plaza"><Icon src={PLAZA_ICON.src} src2x={PLAZA_ICON.src2x} size={PLAZA_ICON.size} />村民廣場</span>
          <div><h2 ref={heading} tabIndex={-1}>點收：{model.title || active.title}</h2>
          <p>{model.availability === 'voided' ? '已作廢｜草稿只能捨棄' :
            [`截止 ${month}/${day}`, model.assignment === ALL_ASSIGNED ? null : model.assignment].filter(Boolean).join('｜')}</p></div>
        </div>
        <button type="button" className="ppt-button ppt-checkin-button ppt-look-btn" disabled={busy} onClick={controller.leave}>離開</button>
      </header>
      <div className="ppt-work-scroll ppt-checkin-people">
        <div className="ppt-checkin-areas">
          {model.availability === 'open' && groups.map(code =>
            <CheckinArea key={code ?? ''} code={code} name={areaName(model, code)} squad={model.groups.get(code)} people={areas.get(code)} draft={draft}
              taskId={active.taskId} disabled={disabled} onMark={controller.mark} />)}
        </div>
      </div>
      <div className="ppt-checkin-live" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions">
        {announcements.map(({ id, text }) => <span key={id}>{text}</span>)}
      </div>
      <Footer controller={controller} plan={plan} disabled={disabled} footer={footer} hidden={hidden} />
    </section>
  )
}
