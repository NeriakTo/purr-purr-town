import { useCallback, useId, useRef, useState } from 'react'
import LineIcon from '../plaza/LineIcon.jsx'
import Icon from '../ui/Icon.jsx'
import MoreMenu from './MoreMenu.jsx'
import PublishForm from './PublishForm.jsx'
import TaskCard from './TaskCard.jsx'
import { openCheckin, openProjection } from './today-entries.js'
import { PROJECTION_ICON, TODAY_ICON } from './today-icons.js'
import { useTodayTasks } from './use-today-tasks.js'
import './today.css'

// 今日任務（工作畫面第二欄）。回傳 Fragment，每一段直接是欄框的子元素，由上到下：
// 標題列（立體小圖加「今日任務」、右邊投影模式鈕）、「發布新任務」、展開時的表單、任務卡清單（欄內捲動區），
// 最後是打開時的「更多」選單（不放進捲動區，才不會被裁掉）。
// 讀到之前只畫標題列與停用的「發布新任務」，不畫任務卡；今天沒有作業時「發布新任務」下面什麼都不放。
// 畫面上的操作都不建立待送：「發布」停用，其餘入口都開只有標題的共用視窗（today-entries.js）。
export default function TodayTasks() {
  const today = useTodayTasks()
  const [formOpen, setFormOpen] = useState(false)
  const [menu, setMenu] = useState(null)
  const publishRef = useRef(null)
  const formId = useId()
  const loaded = today !== undefined
  const menuCard = menu !== null && loaded ? today.cards.find(card => card.taskId === menu.taskId) : undefined

  // 選單那張卡不見了（例如作廢）就把選單關掉。
  if (menu !== null && loaded && menuCard === undefined) setMenu(null)

  const closeMenu = useCallback(() => setMenu(null), [])

  function toggleMenu(card, opener) {
    setMenu(current => (current?.taskId === card.taskId ? null : { taskId: card.taskId, opener }))
  }

  // 捲動卡片清單時關選單；焦點在選單裡時還給「更多」（不捲動畫面）。
  function handleListScroll() {
    if (menu === null) return
    if (document.activeElement?.closest('.ppt-today-menu')) menu.opener.focus({ preventScroll: true })
    setMenu(null)
  }

  function cancelForm() {
    setFormOpen(false)
    publishRef.current?.focus()
  }

  return (
    <>
      <div className="ppt-today__title">
        <h2 className="ppt-today__heading">
          <Icon src={TODAY_ICON.src} src2x={TODAY_ICON.src2x} size={TODAY_ICON.size} />今日任務
        </h2>
        <button
          type="button"
          className="ppt-today-btn ppt-today__projection"
          title="投影模式"
          aria-label="投影模式"
          onClick={event => openProjection(event.currentTarget)}
        >
          <Icon src={PROJECTION_ICON.src} src2x={PROJECTION_ICON.src2x} size={PROJECTION_ICON.size} />
        </button>
      </div>
      <button
        ref={publishRef}
        type="button"
        className="ppt-today__publish"
        aria-expanded={formOpen}
        aria-controls={formOpen ? formId : undefined}
        disabled={!loaded}
        onClick={() => setFormOpen(open => !open)}
      >
        <LineIcon name="plus" />
        <span>發布新任務</span>
      </button>
      {loaded && formOpen && <PublishForm id={formId} defaults={today.form} onCancel={cancelForm} />}
      {loaded && today.cards.length > 0 && (
        <ul className="ppt-work-scroll ppt-today__list" onScroll={handleListScroll}>
          {today.cards.map(card => (
            <TaskCard key={card.taskId} card={card} menuOpen={menuCard?.taskId === card.taskId} onOpen={openCheckin} onToggleMenu={toggleMenu} />
          ))}
        </ul>
      )}
      {menuCard && <MoreMenu key={menuCard.taskId} card={menuCard} opener={menu.opener} onClose={closeMenu} />}
    </>
  )
}
