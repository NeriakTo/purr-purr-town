import LineIcon from './LineIcon.jsx'
import SquadFlag from './SquadFlag.jsx'
import VillagerCard from './VillagerCard.jsx'

// 一個小隊：外框裡上面是標題列（小旗、組名、組長、達成率條、百分比），下面是村民卡格線。
// 全隊都準時（沒有四捨五入的比例恰好是 1）時，「全員達成」取代達成率條，百分比照留。
// 達成率條對螢幕閱讀器隱藏，意思由百分比承載；填色寬度用沒有四捨五入的比例。
export default function Squad({ squad, onOpenCard }) {
  return (
    <div className="ppt-plaza-squad" data-ppt-squad={squad.code} style={{ '--flag': `var(--ppt-flag-${squad.flag})` }}>
      <div className="ppt-plaza-squad__head">
        <div className="ppt-plaza-squad__title">
          <SquadFlag flag={squad.flag} />
          <h3 className="ppt-plaza-squad__name">{squad.name}</h3>
          {squad.leaderName !== null && <span className="ppt-plaza-squad__leader">{`組長 ${squad.leaderName}`}</span>}
        </div>
        <div className="ppt-plaza-squad__rate">
          {squad.allOnTime
            ? <span className="ppt-plaza-allok ppt-look-tag ppt-look-tag--mint"><LineIcon name="star" />全員達成</span>
            : <span className="ppt-plaza-bar" aria-hidden="true"><i className="ppt-plaza-bar__fill" style={{ width: `${squad.ratio * 100}%` }} /></span>}
          <span className="ppt-plaza-squad__pct">{`${squad.percent}%`}</span>
        </div>
      </div>
      <div className="ppt-plaza-grid">
        {squad.cards.map(card => <VillagerCard key={card.studentId} card={card} onOpen={onOpenCard} />)}
      </div>
    </div>
  )
}
