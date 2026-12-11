import Avatar from '../avatar/Avatar.jsx'
import { STATUSES } from '../checkin/checkin-model.js'
import Icon from '../ui/Icon.jsx'
import { ASSIGNMENT_LOADING, UNKNOWN_ASSIGNMENT } from '../read/task-assignments.js'
import LineIcon from './LineIcon.jsx'
import { HOME_STUDY_ICON } from './plaza-icons.js'

// 座號和狀態標記貼齊上角，姓名下方是餘額與完成數。
// 卡片是一顆按鈕，名稱由 card.label 承載（「N號 姓名」開頭，接標記短名稱、完成數與餘額）；四角的小東西只給提示文字。
// card 是 plaza-model.js 的 buildPlaza 算出來的卡；onOpen(card, 按鈕) 由使用的畫面決定要開什麼。

// 標記照這個順序排：欠交、在家自學、待送。
const MARKS = Object.freeze([
  { key: 'overdue', tone: 'overdue', name: '欠交', icon: () => <LineIcon name="warn" /> },
  { key: 'homeStudy', tone: 'home', name: '在家自學', icon: () => <Icon src={HOME_STUDY_ICON.src} src2x={HOME_STUDY_ICON.src2x} size={HOME_STUDY_ICON.size} /> },
  { key: 'pending', tone: 'pending', name: '待送', icon: () => <LineIcon name="up" /> },
])

function Progress({ progress }) {
  if (progress.complete) {
    return <span className="ppt-plaza-card__done ppt-plaza-card__done--all" title="今天的作業完成數">{`${progress.done}/${progress.total}`}</span>
  }
  return <span className="ppt-plaza-card__done" title="今天的作業完成數">{`${progress.done}/${progress.total}`}</span>
}

export default function VillagerCard({ card, onOpen }) {
  const marks = MARKS.filter(mark => card.markers[mark.key])
  if (card.taskStatus) {
    const [label, icon] = card.taskStatus === UNKNOWN_ASSIGNMENT
      ? [ASSIGNMENT_LOADING, 'na'] : STATUSES[card.taskStatus] ?? STATUSES.unavailable
    return <button type="button" className="ppt-plaza-card ppt-plaza-card--result" data-ppt-flag={card.flag}
      data-ppt-student={card.studentId} data-result-status={icon}
      aria-label={`${card.title}，${label}${card.taskQueued ? '，待送' : ''}，開村民護照`} onClick={event => onOpen(card, event.currentTarget)}>
      <span className="ppt-plaza-card__result-status">
        {card.seat !== null && <span className="ppt-plaza-card__seat">{String(card.seat).padStart(2, '0')}</span>}
        <LineIcon name={icon} />{card.taskQueued ? <span className="ppt-plaza-card__queued-status">{label}</span> : label}
        {card.taskQueued && <span className="ppt-plaza-mark ppt-plaza-mark--pending" title="待送"><LineIcon name="up" /></span>}
      </span>
      <span className="ppt-plaza-card__result-person">
        <span className="ppt-plaza-card__name">{card.name}</span>
        {card.checkinResult
          ? <span className="ppt-plaza-card__pic"><Avatar value={card.avatar} size={40} displaySize={56} preferHighDensity /></span>
          : <Avatar value={card.avatar} size={40} displaySize="var(--result-avatar-size)" />}
      </span>
    </button>
  }
  return (
    <button
      type="button"
      className={card.inactive ? 'ppt-plaza-card ppt-plaza-card--inactive' : 'ppt-plaza-card'}
      data-ppt-flag={card.flag}
      data-ppt-student={card.studentId}
      title="開村民護照"
      aria-label={card.label}
      onClick={event => onOpen(card, event.currentTarget)}
    >
      <span className="ppt-plaza-card__cell">
        <span className="ppt-plaza-card__pic"><Avatar value={card.avatar} size={40} displaySize={56} preferHighDensity /></span>
        {card.seat !== null && <span className="ppt-plaza-card__seat">{card.seat}</span>}
        {marks.length > 0 && (
          <span className="ppt-plaza-card__marks">
            {marks.map(mark => <span key={mark.key} className={`ppt-plaza-mark ppt-plaza-mark--${mark.tone}`} title={mark.name}>{mark.icon()}</span>)}
          </span>
        )}
      </span>
      <span className="ppt-plaza-card__name">{card.name}</span>
      <span className="ppt-plaza-card__foot" data-balance={card.balance !== null || undefined}>
        {card.balance !== null && <span className="ppt-plaza-card__balance" title="餘額">{card.balance}</span>}
        {card.progress !== null && <Progress progress={card.progress} />}
      </span>
    </button>
  )
}
