import { useId } from 'react'
import LineIcon from '../plaza/LineIcon.jsx'
import { taskTypeTone } from '../ui/task-type-tone.js'

export default function CheckinTaskRow({ card, menuOpen, onToggleMenu }) {
  const id = useId()
  return (
    <li className="ppt-today-card ppt-checkin-task" data-ppt-task={card.taskId} style={{ '--task-type-tone': taskTypeTone(card.type) }}>
      <button type="button" disabled className="ppt-today-btn ppt-today-card__body" aria-label={card.label}>
        <span className="ppt-today-card__head">
          <span className="ppt-today-card__name">{card.title}</span>
          {card.queued && <span className="ppt-today-card__queued" title="待送"><LineIcon name="up" /></span>}
        </span>
        <span className="ppt-today-card__detail">{card.detail}</span>
      </button>
      <button type="button" id={id} className="ppt-today-btn ppt-today-card__more" aria-haspopup="menu" aria-expanded={menuOpen}
        onClick={event => onToggleMenu(card, event.currentTarget)}>更多</button>
    </li>
  )
}
