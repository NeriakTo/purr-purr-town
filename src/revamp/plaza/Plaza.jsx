import Icon from '../ui/Icon.jsx'
import Fold from './Fold.jsx'
import LineIcon from './LineIcon.jsx'
import PlazaCounts from './PlazaCounts.jsx'
import { openAddVillager, openPassport, openToConfirm } from './plaza-entries.js'
import { PLAZA_ICON } from './plaza-icons.js'
import Squad from './Squad.jsx'
import { usePlaza } from './use-plaza.js'
import VillagerCard from './VillagerCard.jsx'
import './plaza.css'

// 村民廣場（工作畫面第三欄）：由上到下是標題列（左邊名稱、右邊六格）、各小隊、待分配、
// 「在家自學 N 人」與「轉出與封存 N 人」兩條收合列。讀到資料之前只畫標題列的名稱，不畫數字與卡片。
function Unassigned({ cards }) {
  return (
    <div className="ppt-plaza-unassigned">
      <div className="ppt-plaza-unassigned__head">
        <h3 className="ppt-plaza-unassigned__name">待分配</h3>
        <span className="ppt-plaza-unassigned__count">{`${cards.length} 人`}</span>
      </div>
      <div className="ppt-plaza-grid">
        {cards.map(card => <VillagerCard key={card.studentId} card={card} onOpen={openPassport} />)}
        <button type="button" className="ppt-plaza-add" title="新增村民" onClick={event => openAddVillager(event.currentTarget)}>
          <LineIcon name="plus" />
          <span>新增村民</span>
        </button>
      </div>
    </div>
  )
}

export default function Plaza() {
  const plaza = usePlaza()
  return (
    <div className="ppt-plaza">
      <div className="ppt-plaza__title">
        <h2 className="ppt-plaza__heading"><Icon src={PLAZA_ICON.src} src2x={PLAZA_ICON.src2x} size={PLAZA_ICON.size} />村民廣場</h2>
        {plaza !== undefined && <PlazaCounts counts={plaza.counts} onOpenToConfirm={openToConfirm} />}
      </div>
      {plaza !== undefined && (
        <>
          <div className="ppt-plaza__areas">
            {plaza.squads.map(squad => <Squad key={squad.code} squad={squad} onOpenCard={openPassport} />)}
            <Unassigned cards={plaza.unassigned} />
          </div>
          <Fold label="在家自學" cards={plaza.homeStudy} onOpenCard={openPassport} />
          <Fold label="轉出與封存" cards={plaza.departed} onOpenCard={openPassport} />
        </>
      )}
    </div>
  )
}
