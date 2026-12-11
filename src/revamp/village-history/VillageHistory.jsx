import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { spreadsheetErrorMessage } from '../export/load-excel.js'
import { useDeviceDate, machineDate } from '../map/today.js'
import { LOCKED, STATUS } from '../passport/passport-model.js'
import { downloadTaskWorkbook } from '../task-overview/task-overview-export.js'
import DateField from '../ui/DateField.jsx'
import { shownDate } from '../ui/date-text.js'
import { taskTypeTone } from '../ui/task-type-tone.js'
import { filterHistory, historyCards, historyPeriod } from './history-model.js'
import { useHistoryData } from './history-data.js'
import AgentHistory from './AgentHistory.jsx'
import HistoryResult from './HistoryResult.jsx'
import { focusHistoryControl, useHistoryActions } from './use-history-actions.js'
import './village-history.css'

const emptyFilters = { search: '', start: '', end: '', type: '' }

function Filters({ filters, types, onChange }) {
  return <div className="ppt-history__filters">
    <label>搜尋任務名稱
      <input type="search" value={filters.search} onChange={event => onChange('search', event.target.value)} />
    </label>
    <label>起
      <DateField value={filters.start} onChange={value => onChange('start', value)} />
    </label>
    <label>迄
      <DateField value={filters.end} onChange={value => onChange('end', value)} />
    </label>
    <label>任務類型
      <select value={filters.type} onChange={event => onChange('type', event.target.value)}
        className={filters.type ? 'ppt-history__type-selected' : undefined}
        style={filters.type ? { '--task-type-tone': taskTypeTone(filters.type) } : undefined}>
        <option value="">全部</option>
        {types.map(type => <option key={type}>{type}</option>)}
      </select>
    </label>
  </div>
}

function StatusButtons({ person, disabled, onMark }) {
  return <div className="ppt-history__actions ppt-history__marks">
    {Object.entries(STATUS).map(([status, label]) => <button key={status} type="button"
      className="ppt-button ppt-button--status" data-ppt-status={status} aria-pressed={person.status === status}
      aria-label={[person.seat, person.name, '記成' + label].filter(value => value != null).join(' ')}
      disabled={disabled || !person.version || person.blocked}
      onClick={event => onMark(status, event.currentTarget)}>{label}</button>)}
  </div>
}

function PersonName({ person }) {
  return <span className="ppt-history__who">
    {person.seat != null && <span className="ppt-history__seat">{person.seat}</span>}
    <span>{person.name}</span>
  </span>
}

function HistoryCard({ card, expanded, toggle, download, writeDisabled, busy, mark, batch, startBatch, cancelBatch, select, selectAll }) {
  const id = useId()
  const candidates = card.people.filter(person => person.version && !person.blocked)
  const selected = batch ? card.people.flatMap(person => batch.selected.has(person.id) ? [batch.selected.get(person.id)] : []) : []
  return <article className="ppt-history__card" data-history-card={card.id}>
    <div className="ppt-history__card-head">
      <div className="ppt-history__task">
        <h3>{card.title}</h3>
        {card.type === '訂正' && <span className="ppt-history__legacy">舊資料</span>}
        <time dateTime={card.due}>截止 {shownDate(card.due)}</time>
        <small>完成 {card.done}／{card.total}</small>
      </div>
      <div className="ppt-history__actions">
        <button type="button" className="ppt-button" disabled={!card.exportable} onClick={download}>匯出</button>
        {expanded && <button type="button" className="ppt-button" disabled={writeDisabled || !candidates.length}
          onClick={event => startBatch(card, event.currentTarget)}>批次操作</button>}
        <button type="button" className="ppt-button" aria-label={expanded ? '收起' : '展開'}
          aria-expanded={expanded} aria-controls={id} onClick={toggle}>
          {expanded ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
        </button>
      </div>
    </div>
    {expanded && <div className="ppt-history__people" id={id}>
      {!card.version && <p role="alert">這筆資料還沒讀完整。</p>}
      {batch && <div className="ppt-history__actions ppt-history__batch">
        <button type="button" className="ppt-button" disabled={busy} onClick={() => selectAll(candidates)}>全選</button>
        <button type="button" className="ppt-button" disabled={busy} onClick={() => selectAll([])}>取消全選</button>
        {Object.entries(STATUS).map(([status, label]) => <button key={status} type="button"
          className="ppt-button ppt-button--status" data-ppt-status={status} disabled={!selected.length || writeDisabled || busy}
          onClick={async () => { if (await mark(card, selected, status, batch.trigger, true)) cancelBatch(true) }}>{label}</button>)}
        <button type="button" className="ppt-button" onClick={() => cancelBatch(true)}>取消</button>
      </div>}
      {card.people.map(person => <div className="ppt-history__person" key={person.id} data-history-person={person.id}>
        {batch ? <label className="ppt-history__check">
          <input type="checkbox" checked={batch.selected.has(person.id)}
            disabled={writeDisabled || busy || !person.version || person.blocked} onChange={() => select(person)} />
          <PersonName person={person} />
        </label> : <PersonName person={person} />}
        {batch ? <span>{STATUS[person.status]}</span> :
          <StatusButtons person={person} disabled={writeDisabled || busy}
            onMark={(status, trigger) => void mark(card, [person], status, trigger)} />}
      </div>)}
    </div>}
  </article>
}

export default function VillageHistory({ context }) {
  const { db, scope, isActive } = context
  const reason = useClassWritePolicy(scope)?.reason
  const data = useHistoryData(db, scope)
  const root = useRef(null)
  const today = machineDate(useDeviceDate())
  const [tab, setTab] = useState('today')
  const [filters, setFilters] = useState(emptyFilters)
  const [expanded, setExpanded] = useState(null)
  const [downloadError, setDownloadError] = useState('')
  const [batch, setBatch] = useState(null)
  const actions = useHistoryActions(context, data, focusFallback, locateReview)
  const cards = data ? historyCards(data.overview, today).map(card => ({
    ...card, people: card.people.map(person => ({ ...person, blocked: data.blocked(card, person) })),
  })) : []
  const types = [...new Set(cards.map(card => card.type).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hant-TW'))
  const visible = filterHistory(cards, filters)
  const invalidPeriod = filters.start && filters.end && filters.start > filters.end

  function cardElement(id) {
    return [...(root.current?.querySelectorAll('[data-history-card]') ?? [])].find(element => element.dataset.historyCard === id)
  }

  function focusFallback(taskId) {
    return cardElement(taskId)?.querySelector('[aria-expanded]') ?? root.current?.querySelector('input[type="search"]')
  }

  function locateReview(taskId, studentId) {
    setFilters(emptyFilters)
    setExpanded(taskId)
    setBatch(null)
    focusHistoryControl(null, () => {
      const row = [...(cardElement(taskId)?.querySelectorAll('[data-history-person]') ?? [])]
        .find(element => element.dataset.historyPerson === studentId)
      const button = row?.querySelector('[data-ppt-status="on_time"]')
      return button && !button.disabled ? button : focusFallback(taskId)
    })
  }

  function cancelBatch(restoreFocus = false) {
    if (restoreFocus) focusHistoryControl(batch?.trigger)
    setBatch(null)
  }

  function select(person) {
    setBatch(current => {
      const selected = new Map(current.selected)
      if (selected.has(person.id)) selected.delete(person.id)
      else selected.set(person.id, person)
      return { ...current, selected }
    })
  }

  function selectAll(candidates) {
    setBatch(current => ({ ...current, selected: new Map(candidates.map(person =>
      [person.id, current.selected.get(person.id) ?? person])) }))
  }

  async function download(card, opener) {
    setDownloadError('')
    try {
      await downloadTaskWorkbook(data.confirmed, card.id, data.classroomName, opener.closest('[data-ppt-dialog]'))
    } catch (error) {
      if (isActive()) setDownloadError(spreadsheetErrorMessage(error))
    }
  }

  return <div ref={root} className="ppt-history" aria-busy={data === undefined}>
    <div className="ppt-history__tabs" role="group" aria-label="村莊歷史檢視">
      <button type="button" className="ppt-button" aria-pressed={tab === 'today'}
        onClick={() => setTab('today')}>小野做了什麼</button>
      <button type="button" className="ppt-button" aria-pressed={tab === 'archive'}
        onClick={() => setTab('archive')}>過期任務</button>
    </div>
    <AgentHistory context={context} data={data} hidden={tab !== 'today'} writeDisabled={Boolean(reason || data?.notCreated)} />
    {tab === 'archive' && <>
      <Filters filters={filters} types={types} onChange={(key, value) => {
        setFilters(current => ({ ...current, [key]: value }))
        cancelBatch()
      }} />
      <div className="ppt-history__scroll">
        {data === null && <p role="alert">讀不到村莊歷史。</p>}
        {(reason || data?.notCreated) && <p role="alert">{reason || LOCKED}</p>}
        {downloadError && <p role="alert">{downloadError}</p>}
        <HistoryResult actions={actions} onClose={() => {
          focusHistoryControl(actions.result?.trigger, () => focusFallback(actions.result?.taskId))
          actions.dismiss()
        }} />
        {data && <>
          <p className="ppt-history__period">{historyPeriod(visible.length, filters)}</p>
          {invalidPeriod && <p role="alert">起日不得晚於迄日。</p>}
          {!invalidPeriod && !visible.length && <p>{cards.length ? '搜尋無結果' : '沒有已過期的歷史任務'}</p>}
          {visible.map(card => <HistoryCard key={card.id} card={card} expanded={expanded === card.id}
            toggle={() => { setExpanded(expanded === card.id ? null : card.id); cancelBatch() }}
            download={event => void download(card, event.currentTarget)} writeDisabled={Boolean(reason || data.notCreated || !card.version)}
            busy={actions.busy} mark={actions.mark} batch={batch?.taskId === card.id ? batch : null}
            startBatch={(target, trigger) => setBatch({ taskId: target.id, trigger, selected: new Map() })}
            cancelBatch={cancelBatch} select={select} selectAll={selectAll} />)}
        </>}
      </div>
    </>}
  </div>
}
