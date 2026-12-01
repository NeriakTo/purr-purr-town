import { ChevronDown, ChevronUp } from 'lucide-react'
import { useId, useState } from 'react'
import { useDeviceDate, machineDate } from '../map/today.js'
import { LOCKED, STATUS } from '../passport/passport-model.js'
import { useOverview } from '../task-overview/task-overview-data.js'
import { downloadTaskWorkbook } from '../task-overview/task-overview-export.js'
import { filterHistory, historyCards, historyPeriod } from './history-model.js'
import './village-history.css'

const emptyFilters = { search: '', start: '', end: '', type: '' }

function Filters({ filters, types, onChange }) {
  return <div className="ppt-history__filters">
    <label>搜尋任務名稱
      <input type="search" value={filters.search} onChange={event => onChange('search', event.target.value)} />
    </label>
    <label>起
      <input type="date" value={filters.start} onChange={event => onChange('start', event.target.value)} />
    </label>
    <label>迄
      <input type="date" value={filters.end} onChange={event => onChange('end', event.target.value)} />
    </label>
    <label>任務類型
      <select value={filters.type} onChange={event => onChange('type', event.target.value)}>
        <option value="">全部</option>
        {types.map(type => <option key={type}>{type}</option>)}
      </select>
    </label>
  </div>
}

function HistoryCard({ card, expanded, toggle, download }) {
  const id = useId()
  return <article className="ppt-history__card" data-history-card={card.id}>
    <div className="ppt-history__card-head">
      <div className="ppt-history__task">
        <h3>{card.title}</h3>
        {card.type === '訂正' && <span className="ppt-history__legacy">舊資料</span>}
        <time dateTime={card.due}>截止 {card.due}</time>
        <small>完成 {card.done}／{card.total}</small>
      </div>
      <div className="ppt-history__actions">
        <button type="button" className="ppt-button" disabled={!card.exportable} onClick={download}>匯出</button>
        <button type="button" className="ppt-button" aria-label={expanded ? '收起' : '展開'}
          aria-expanded={expanded} aria-controls={id} onClick={toggle}>
          {expanded ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
        </button>
      </div>
    </div>
    {expanded && <div className="ppt-history__people" id={id}>
      {!card.version && <p role="alert">這筆資料還沒讀完整。</p>}
      {card.people.map(person => <div className="ppt-history__person" key={person.id}>
        <span className="ppt-history__who">
          {person.seat != null && <span className="ppt-history__seat">{person.seat}</span>}
          <span>{person.name}</span>
        </span>
        <span>{STATUS[person.status]}</span>
      </div>)}
    </div>}
  </article>
}

export default function VillageHistory({ context }) {
  const { db, scope, isActive } = context
  const data = useOverview(db, scope)
  const today = machineDate(useDeviceDate())
  const [filters, setFilters] = useState(emptyFilters)
  const [expanded, setExpanded] = useState(null)
  const [downloadError, setDownloadError] = useState(false)
  const cards = data ? historyCards(data.overview, today) : []
  const types = [...new Set(cards.map(card => card.type).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hant-TW'))
  const visible = filterHistory(cards, filters)
  const invalidPeriod = filters.start && filters.end && filters.start > filters.end

  async function download(card, opener) {
    setDownloadError(false)
    try {
      await downloadTaskWorkbook(data.confirmed, card.id, data.classroomName, opener.closest('[data-ppt-dialog]'))
    } catch {
      if (isActive()) setDownloadError(true)
    }
  }

  return <div className="ppt-history" aria-busy={data === undefined}>
    <Filters filters={filters} types={types} onChange={(key, value) => setFilters(current => ({ ...current, [key]: value }))} />
    <div className="ppt-history__scroll">
      {data === null && <p role="alert">讀不到村莊歷史。</p>}
      {data?.notCreated && <p role="alert">{LOCKED}</p>}
      {downloadError && <p role="alert">有變更未送成。</p>}
      {data && <>
        <p className="ppt-history__period">{historyPeriod(visible.length, filters)}</p>
        {invalidPeriod && <p role="alert">起日不得晚於迄日。</p>}
        {!invalidPeriod && !visible.length && <p>{cards.length ? '搜尋無結果' : '沒有已過期的歷史任務'}</p>}
        {visible.map(card => <HistoryCard key={card.id} card={card} expanded={expanded === card.id}
          toggle={() => setExpanded(expanded === card.id ? null : card.id)}
          download={event => void download(card, event.currentTarget)} />)}
      </>}
    </div>
  </div>
}
