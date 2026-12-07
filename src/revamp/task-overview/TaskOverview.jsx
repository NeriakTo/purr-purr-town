import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ClipboardList, ClipboardCheck, FileText } from 'lucide-react'
import { STATUS, monthDay } from '../passport/passport-model.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { taskTypeTone } from '../ui/task-type-tone.js'
import TaskOverviewCorrections from './TaskOverviewCorrections.jsx'
import { filterTasks, peopleGroups } from './task-overview-model.js'

const tabs = [['work', '作業'], ['correction', '訂正']]
const baseFilters = [['all', '全部'], ['unfinished', '未完成'], ['completed', '已完成']]
const TYPE_FILTER_PREFIX = 'type:'
const icons = { pending: 'pend', on_time: 'ok', late: 'late', missing: 'miss', leave: 'leave', exempt: 'ex', makeup: 're' }

export function OverviewButton({ children, className = '', ...props }) {
  return <button type="button" className={('ppt-button ' + className).trim()} {...props}>{children}</button>
}

function Filters({ filters, select, current }) {
  return <div className="ppt-task-overview__filters" role="group" aria-label="篩選">
    {filters.map(([id, label, count, tone]) => <OverviewButton key={id} aria-pressed={id === current}
      className={tone ? 'ppt-task-overview__type-filter' : undefined}
      style={tone ? { '--task-type-tone': tone } : undefined}
      onClick={() => select(id)}>{label} {count}</OverviewButton>)}
  </div>
}

function TaskPeople({ card, disabled, actions, batch, restrictedIds }) {
  const activeBatch = batch?.taskId === card.id
  return <div className="ppt-task-overview__people">
    {!card.voided && !activeBatch && <OverviewButton onClick={event => actions?.startBatch(card, event.currentTarget)}
      disabled={disabled || !actions.candidates(card).length}>批次操作</OverviewButton>}
    {peopleGroups(card).map(group => <section key={group.key}>
      <h4><LineIcon name={icons[group.key]} />{group.label} {group.people.length}</h4>
      <div className="ppt-task-overview__chips">
        {group.people.map(person => {
          const label = [person.seat, person.name, STATUS[person.status]].join(' ')
          const blocked = actions.blocked(card, person)
          const content = <>
            <span className="ppt-task-overview__seat">{person.seat}</span>
            <span>{person.name}</span>
            {person.automatic && <small>自動</small>}
            {person.queued && <small>待送</small>}
          </>
          return <div className="ppt-task-overview__person" key={person.id} data-overview-student={person.id}>
            {card.voided || (activeBatch && person.status !== 'pending')
              ? <span className="ppt-task-overview__chip">{content}</span>
              : activeBatch
                ? <label className="ppt-task-overview__chip">
                  <input type="checkbox" aria-label={label} disabled={disabled || !person.version || blocked}
                    checked={batch.selected.has(person.id)} onChange={() => actions.toggleSelected(person)} />
                  {content}
                </label>
                : <OverviewButton aria-label={label} className="ppt-button--status"
                  data-ppt-status={person.status} disabled={disabled || !person.version || blocked ||
                    (person.restricted && !actions.canAsk(card, person))}
                  onClick={event => actions?.mark(card, [person], person.status === 'pending' ? 'on_time' : 'pending', event.currentTarget)}>
                  {content}
                </OverviewButton>}
            {!card.voided && !activeBatch && person.restricted && person.status !== 'makeup' && person.version?.rev !== 0 &&
              <OverviewButton aria-label={person.seat + ' ' + person.name + ' 記成補交'}
                className="ppt-button--status" data-ppt-status="makeup" disabled={disabled || blocked || !person.version}
                onClick={event => actions.mark(card, [person], 'makeup', event.currentTarget)}>補交</OverviewButton>}
            {!card.voided && blocked && actions.readGap && <small role="status">已有較新的紀錄，請核對目前狀態。</small>}
            {restrictedIds?.has(person.id) && <small role="alert">這筆舊紀錄的扣分還沒裁決。</small>}
          </div>
        })}
      </div>
    </section>)}
    {card.unresolved?.length > 0 && <div className="ppt-task-overview__chips">
      {card.unresolved.map(person => <OverviewButton key={person.id} disabled>
        <span className="ppt-task-overview__seat">{person.seat}</span><span>{person.name}</span>
      </OverviewButton>)}
    </div>}
    {!card.voided && <OverviewButton onClick={() => actions?.showDay(card.due)}>前往該日期</OverviewButton>}
  </div>
}

function TaskCard({ card, expand, expanded, data, actions, batch, restricted }) {
  const headingId = useId()
  const TypeIcon = card.type === '考試' ? ClipboardCheck : card.type === '回條' ? FileText : ClipboardList
  const disabled = data.writeReason || data.notCreated || !card.version || Boolean(actions?.busy)
  return <article className="ppt-task-overview__card" data-task-overview-card={card.id}
    data-voided={card.voided} aria-labelledby={headingId}>
    <header className="ppt-task-overview__card-head">
      <span className="ppt-task-overview__type-icon"><TypeIcon size={21} aria-hidden="true" /></span>
      <div className="ppt-task-overview__task">
        <div className="ppt-task-overview__metadata">
          <small>截止 {monthDay(card.due)}</small>
          <small>{card.type}</small>
        </div>
        <h3 id={headingId}>{card.title}</h3>
        {card.published && card.published !== card.due && <small>建立 {monthDay(card.published)}</small>}
      </div>
      {card.voided ? <span>已作廢</span> : <div className="ppt-task-overview__progress">
        <b>{card.done}/{card.total}</b>
        <small>{card.assignmentsLoading ? '載入中' : card.remaining ? '剩 ' + card.remaining + ' 人' : '全員完成'}</small>
      </div>}
      <div className="ppt-task-overview__actions">
        <OverviewButton disabled={!card.exportable} onClick={event => actions?.download(card, event.currentTarget)}>匯出</OverviewButton>
        {card.voided
          ? <OverviewButton disabled={disabled} data-task-overview-restore
            onClick={event => actions?.restore(card, event.currentTarget)}>恢復</OverviewButton>
          : <>
            <OverviewButton disabled={disabled} onClick={event => actions?.record(card, event.currentTarget)}>記訂正</OverviewButton>
            <OverviewButton disabled={disabled} data-task-overview-void
              onClick={event => actions?.void(card, event.currentTarget)}>作廢</OverviewButton>
          </>}
        <OverviewButton aria-expanded={expanded} onClick={expand}>{expanded ? '收起' : '展開'}</OverviewButton>
      </div>
      {!card.voided && <progress max={card.total || 1} value={card.assignmentsLoading ? undefined : card.total ? card.done : 1}
        aria-label={card.done + '/' + card.total} />}
    </header>
    {card.queued && <small>待送</small>}
    {expanded && <TaskPeople card={card} disabled={disabled} actions={actions} batch={batch}
      restrictedIds={restricted?.taskId === card.id ? restricted.ids : null} />}
  </article>
}

function StudentView({ students }) {
  return students.length
    ? <div className="ppt-task-overview__list">
      {students.map(person => <article className="ppt-task-overview__card ppt-task-overview__student" key={person.id}>
        <h3><span className="ppt-task-overview__seat">{person.seat}</span><span>{person.name}</span></h3>
        <div className="ppt-task-overview__chips">
          {person.tasks.map(task => <span className="ppt-task-overview__chip" key={task.id}>
            <LineIcon name={icons[task.status]} />{task.title} · {STATUS[task.status]}
          </span>)}
          {person.corrections.map(round => <span className="ppt-task-overview__chip" key={round.id}>
            <LineIcon name="re" />{round.title} · 要訂正
          </span>)}
        </div>
      </article>)}
    </div>
    : <p>沒有符合條件的任務</p>
}

export default function TaskOverview({ data, actions, renderBatch, results, batch, restricted, focusSelection, destinationTaskId }) {
  const id = useId()
  const [tab, setTab] = useState('work')
  const [view, setView] = useState('tasks')
  const [filter, setFilter] = useState(null)
  const [correctionFilter, setCorrectionFilter] = useState('ongoing')
  const [expanded, setExpanded] = useState(new Set())
  const scrollRef = useRef(null)
  const focusedDestination = useRef(false)

  const overview = data?.overview
  const destinationFilter = overview?.voided.some(card => card.id === destinationTaskId) ? 'voided' : 'all'
  const displayedFilter = focusSelection?.filter ?? filter ?? destinationFilter
  const displayedTab = focusSelection ? 'work' : tab
  const displayedView = focusSelection ? 'tasks' : view
  const filters = overview ? [
    ...baseFilters.map(([key, label]) => [key, label, filterTasks(overview, key).length]),
    ...overview.types.map(type => {
      const key = TYPE_FILTER_PREFIX + type
      return [key, type, filterTasks(overview, key, type).length, taskTypeTone(type)]
    }),
    ['voided', '已作廢', overview.voided.length],
  ] : []

  function chooseTab(next) {
    actions?.cancelBatch()
    actions?.releaseSelection()
    setTab(next)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  function keyboardTab(event) {
    if (!['Home', 'End', 'ArrowRight', 'ArrowLeft'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'work' : event.key === 'End' ? 'correction' : displayedTab === 'work' ? 'correction' : 'work'
    chooseTab(next)
    const index = tabs.findIndex(([key]) => key === next)
    event.currentTarget.parentElement.children[index]?.focus()
  }

  function chooseFilter(value) {
    actions?.cancelBatch()
    actions?.releaseSelection()
    setFilter(value)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  function toggleCard(cardId) {
    if (batch?.taskId === cardId) actions.cancelBatch()
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(cardId)) next.delete(cardId)
      else next.add(cardId)
      return next
    })
  }

  const selectedType = displayedFilter.startsWith(TYPE_FILTER_PREFIX) ? displayedFilter.slice(TYPE_FILTER_PREFIX.length) : undefined
  const cards = overview && filterTasks(overview, displayedFilter, selectedType)
  const hasDestination = Boolean(destinationTaskId && cards?.some(card => card.id === destinationTaskId))
  useLayoutEffect(() => {
    const initial = hasDestination && !focusedDestination.current
    if (!focusSelection && !initial) return
    const id = focusSelection?.taskId ?? destinationTaskId
    const panel = scrollRef.current
    const target = [...panel.querySelectorAll('[data-task-overview-card]')]
      .find(element => element.dataset.taskOverviewCard === id)
    if (!focusSelection && !target) return
    if (initial) focusedDestination.current = true
    const button = target?.querySelector('[data-task-overview-restore], [data-task-overview-void]')
    if (button && !button.disabled) button.focus()
    else if (initial && target) { target.tabIndex = -1; target.focus() }
    else panel.parentElement.querySelector('.ppt-task-overview__filters button[aria-pressed="true"]')?.focus()
  }, [destinationTaskId, focusSelection, hasDestination])
  return <div className="ppt-task-overview">
    <div className="ppt-task-overview__head">
      <div role="tablist" className="ppt-task-overview__tabs">
        {tabs.map(([key, label]) => <OverviewButton key={key} role="tab" id={id + '-' + key}
          aria-selected={displayedTab === key} tabIndex={displayedTab === key ? 0 : -1} aria-controls={id + '-panel'}
          onClick={() => chooseTab(key)} onKeyDown={keyboardTab}>{label}</OverviewButton>)}
      </div>
      {displayedTab === 'work' && <div className="ppt-task-overview__row" role="group" aria-label="看法">
        {[['tasks', '依作業'], ['students', '依學生']].map(([key, label]) =>
          <OverviewButton key={key} aria-pressed={displayedView === key} onClick={() => {
            actions?.cancelBatch()
            actions?.releaseSelection()
            setView(key)
            if (scrollRef.current) scrollRef.current.scrollTop = 0
          }}>{label}</OverviewButton>)}
      </div>}
    </div>
    <div className="ppt-task-overview__panel" role="tabpanel" id={id + '-panel'} aria-labelledby={id + '-' + displayedTab}>
      {overview && displayedTab === 'work' && displayedView === 'tasks' && <Filters filters={filters} select={chooseFilter}
        current={displayedFilter} />}
      {overview && displayedTab === 'correction' && <Filters filters={[
        ['ongoing', '進行中', overview.ongoing.length], ['ended', '已結束', overview.ended.length],
      ]} current={correctionFilter} select={setCorrectionFilter} />}
      {overview && (data.writeReason || data.notCreated) && <p role="status">{data.writeReason || '這個班沒有建成，不能再記'}</p>}
      {results}
      {displayedView === 'tasks' && displayedTab === 'work' && renderBatch?.()}
      <div className="ppt-task-overview__scroll" ref={scrollRef}>
        {data === null && <p role="alert">暫時讀不到任務。</p>}
        {overview && displayedTab === 'correction' && <TaskOverviewCorrections data={data} ended={correctionFilter === 'ended'} />}
        {overview && displayedTab === 'work' && (displayedView === 'students' ? <StudentView students={overview.students} /> :
          cards.length ? <div className="ppt-task-overview__list">
            {cards.map(card => <TaskCard key={card.id} card={card} data={data} actions={actions} restricted={restricted}
              expanded={expanded.has(card.id)} expand={() => toggleCard(card.id)} batch={batch} />)}
          </div> : <p>沒有符合條件的任務</p>)}
      </div>
    </div>
  </div>
}
