import Icon from '../ui/Icon.jsx'
import { openVillagerPassport } from '../passport/open-passport.js'
import Fold from './Fold.jsx'
import LineIcon from './LineIcon.jsx'
import PlazaCounts from './PlazaCounts.jsx'
import { openAddVillager, openPassport, openToConfirm } from './plaza-entries.js'
import { PLAZA_ICON } from './plaza-icons.js'
import { NOT_ASSIGNED, plazaTaskStatus } from './plaza-model.js'
import { ratePercent } from '../work/completion-rate.js'
import Squad from './Squad.jsx'
import { usePlaza } from './use-plaza.js'
import VillagerCard from './VillagerCard.jsx'
import './plaza.css'

// 村民廣場（工作畫面第三欄）：由上到下是標題列（左邊名稱、右邊六格）、各小隊、待分配、
// 「在家自學 N 人」與「轉出與封存 N 人」兩條收合列。讀到資料之前只畫標題列的名稱，不畫數字與卡片。
function Unassigned({ cards, onOpenCard, showAdd }) {
  if (!cards.length && !showAdd) return null
  return (
    <div className="ppt-plaza-unassigned">
      <div className="ppt-plaza-unassigned__head">
        <h3 className="ppt-plaza-unassigned__name">待分配</h3>
        <span className="ppt-plaza-unassigned__count">{`${cards.length} 人`}</span>
      </div>
      <div className="ppt-plaza-grid">
        {cards.map(card => <VillagerCard key={card.studentId} card={card} onOpen={onOpenCard} />)}
        {showAdd && <button type="button" className="ppt-plaza-add" title="新增村民" onClick={event => openAddVillager(event.currentTarget)}>
          <LineIcon name="plus" />
          <span>新增村民</span>
        </button>}
      </div>
    </div>
  )
}

export default function Plaza({ round } = {}) {
  const plaza = usePlaza()
  const date = round?.date?.slice(5).split('-').map(Number).join('/')
  function resultCard(card) {
    const status = plazaTaskStatus(plaza.taskStatuses, round.taskId, card.studentId)
    return { ...card, taskStatus: status }
  }
  function resultSquad(squad) {
    const cards = squad.cards.map(resultCard)
    const counted = cards.filter(({ taskStatus }) => ![NOT_ASSIGNED, 'leave', 'exempt'].includes(taskStatus)).length
    const onTime = cards.filter(({ taskStatus }) => taskStatus === 'on_time').length
    const ratio = counted ? onTime / counted : 0
    return { ...squad, cards, ratio, percent: ratePercent(ratio), allOnTime: ratio === 1 }
  }
  const onOpenCard = round ? (card, opener) => openVillagerPassport(card, opener,
    { taskId: card.taskStatus === NOT_ASSIGNED ? undefined : round.taskId }) : openPassport
  return (
    <div className="ppt-plaza" data-checkin-round={round?.roundId}>
      <div className="ppt-plaza__title">
        <h2 className="ppt-plaza__heading"><Icon src={PLAZA_ICON.src} src2x={PLAZA_ICON.src2x} size={PLAZA_ICON.size} />村民廣場</h2>
        {round ? <div className="ppt-plaza__result-task"><strong>{round.title}</strong>
          {date && <span>{date}｜全班</span>}</div> :
          plaza !== undefined && <PlazaCounts counts={plaza.counts} onOpenToConfirm={openToConfirm} />}
      </div>
      {plaza !== undefined && (
        <>
          <div className="ppt-plaza__areas">
            {plaza.squads.map(squad => <Squad key={squad.code} squad={round ? resultSquad(squad) : squad} onOpenCard={onOpenCard} />)}
            <Unassigned cards={round ? plaza.unassigned.map(resultCard) : plaza.unassigned}
              onOpenCard={onOpenCard} showAdd={!round} />
          </div>
          <Fold label="在家自學" cards={round ? plaza.homeStudy.map(resultCard) : plaza.homeStudy} onOpenCard={onOpenCard} />
          <Fold label="轉出與封存" cards={round ? plaza.departed.map(resultCard) : plaza.departed} onOpenCard={onOpenCard} />
        </>
      )}
    </div>
  )
}
