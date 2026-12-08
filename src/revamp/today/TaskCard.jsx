import { useId } from 'react'
import LineIcon from '../plaza/LineIcon.jsx'
import { taskTypeCardTones } from '../ui/task-type-tone.js'

// 任務卡：任務名旁顯示類型標籤，主體是一顆按鈕，第二行以圓點分隔截止日、待收數與完成數。
// 右邊「更多」。作業名只顯示一行，太長用省略號；完整的作業名與第二行在主體的按鈕名稱裡。
// 有還沒送到的變更時，作業名那一行最右邊有待送標記。
// card 是 today-model.js 的 buildTodayTasks 算出來的卡；onOpen(card, 主體) 與 onToggleMenu(card, 「更多」) 由使用的畫面決定。
export default function TaskCard({ card, menuOpen, busy, disabled, onOpen, onToggleMenu }) {
  const moreId = useId()
  const checkedIn = !disabled && card.checkedIn
  return (
    <li className={disabled ? 'ppt-today-card ppt-checkin-task' : 'ppt-today-card'}
      data-ppt-task={card.taskId} style={taskTypeCardTones(card.type)}>
      <button type="button" className="ppt-today-btn ppt-today-card__body" aria-label={card.label}
        disabled={disabled} aria-busy={(!disabled && busy) || undefined}
        onClick={event => onOpen(card, event.currentTarget)}>
        <span className="ppt-today-card__head">
          <span className="ppt-look-tag ppt-today-card__type">{card.type}</span>
          <span className="ppt-today-card__name">{card.title}</span>
          {card.queued && <span className="ppt-today-card__queued" title="待送"><LineIcon name="up" /></span>}
        </span>
        <span className="ppt-today-card__detail" data-checked-in={checkedIn || undefined}>
          {checkedIn && <LineIcon name="ok" />}{card.due ? <>
            <span>{card.due}</span>{' '}
            <i className="ppt-today-card__dot" aria-hidden="true" />
            <span>待收 <b>{card.pending}</b></span>{' '}
            <i className="ppt-today-card__dot" aria-hidden="true" />
            <span>完成 <b>{`${card.done}/${card.total}`}</b></span>
          </> : card.detail}
        </span>
      </button>
      <button
        type="button"
        id={moreId}
        className="ppt-look-icon-btn ppt-today-card__more"
        aria-label="更多" title="更多"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={event => onToggleMenu(card, event.currentTarget)}
      >
        <svg className="ppt-look-ico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" />
        </svg>
      </button>
    </li>
  )
}
