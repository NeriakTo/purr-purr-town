import Icon from '../ui/Icon.jsx'
import { PLAZA_ICON } from './plaza-icons.js'
import Squad from './Squad.jsx'
import { usePlaza } from './use-plaza.js'
import './plaza.css'

// 村民廣場（工作畫面第三欄）：由上到下是標題列、各小隊。
// 讀到資料之前只畫標題列，不畫數字與卡片。
const noop = () => {}

export default function Plaza() {
  const plaza = usePlaza()
  return (
    <div className="ppt-plaza">
      <div className="ppt-plaza__title">
        <h2 className="ppt-plaza__heading"><Icon src={PLAZA_ICON.src} src2x={PLAZA_ICON.src2x} size={PLAZA_ICON.size} />村民廣場</h2>
      </div>
      {plaza !== undefined && (
        <div className="ppt-plaza__areas">
          {plaza.squads.map(squad => <Squad key={squad.code} squad={squad} onOpenCard={noop} />)}
        </div>
      )}
    </div>
  )
}
