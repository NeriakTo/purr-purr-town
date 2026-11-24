import LineIcon from '../plaza/LineIcon.jsx'
import Icon from '../ui/Icon.jsx'
import TaskCard from './TaskCard.jsx'
import { PROJECTION_ICON, TODAY_ICON } from './today-icons.js'
import { useTodayTasks } from './use-today-tasks.js'
import './today.css'

// 今日任務（工作畫面第二欄）。回傳 Fragment，每一段直接是欄框的子元素，由上到下：
// 標題列（立體小圖加「今日任務」、右邊投影模式鈕）、「發布新任務」、任務卡清單（欄內捲動區）。
// 讀到之前只畫標題列與停用的「發布新任務」，不畫任務卡；今天沒有作業時「發布新任務」下面什麼都不放。
// 表單、「更多」選單與各入口在下一段接上。
const none = () => {}

export default function TodayTasks() {
  const today = useTodayTasks()
  const loaded = today !== undefined

  return (
    <>
      <div className="ppt-today__title">
        <h2 className="ppt-today__heading">
          <Icon src={TODAY_ICON.src} src2x={TODAY_ICON.src2x} size={TODAY_ICON.size} />今日任務
        </h2>
        <button type="button" className="ppt-today-btn ppt-today__projection" title="投影模式" aria-label="投影模式">
          <Icon src={PROJECTION_ICON.src} src2x={PROJECTION_ICON.src2x} size={PROJECTION_ICON.size} />
        </button>
      </div>
      <button type="button" className="ppt-today__publish" aria-expanded={false} disabled={!loaded}>
        <LineIcon name="plus" />
        <span>發布新任務</span>
      </button>
      {loaded && today.cards.length > 0 && (
        <ul className="ppt-work-scroll ppt-today__list">
          {today.cards.map(card => <TaskCard key={card.taskId} card={card} menuOpen={false} onOpen={none} onToggleMenu={none} />)}
        </ul>
      )}
    </>
  )
}
