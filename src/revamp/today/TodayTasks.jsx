import { useCallback, useId, useRef, useState } from 'react'
import { describeResultRow } from '../checkin-result/result-model.js'
import { checkinRoundIsFromDay } from '../checkin-result/result-storage.js'
import CheckinTaskRow from '../checkin/CheckinTaskRow.jsx'
import { DEFAULT_MARK } from '../checkin/checkin-model.js'
import { useViewedDay } from '../journal/viewed-day.js'
import LineIcon from '../plaza/LineIcon.jsx'
import Icon from '../ui/Icon.jsx'
import MoreMenu from './MoreMenu.jsx'
import PublishForm from './PublishForm.jsx'
import PublishResult from './PublishResult.jsx'
import TaskCard from './TaskCard.jsx'
import { DiscardCheckinDraftMenuContext, LastCheckinResultMenuContext, openCheckin, openProjection } from './today-entries.js'
import { PROJECTION_ICON, TODAY_ICON } from './today-icons.js'
import { taskName } from './today-model.js'
import { useTodayTasks } from './use-today-tasks.js'
import './today.css'

// 今日任務（工作畫面第二欄）。回傳 Fragment，每一段直接是欄框的子元素，由上到下：
// 標題列（立體小圖加「今日任務」、右邊投影模式鈕）、「發布新任務」、展開時的表單、任務卡清單（欄內捲動區），
// 最後是打開時的「更多」選單（不放進捲動區，才不會被裁掉）。
// 讀到之前只畫標題列與停用的「發布新任務」，不畫任務卡；今天沒有作業時「發布新任務」下面什麼都不放。
// 任務主體切換廣場的點收狀態。更多與投影維持既有共用視窗。
export default function TodayTasks({ checkin } = {}) {
  const today = useTodayTasks()
  const { date, today: deviceDay } = useViewedDay()
  const [formOpen, setFormOpen] = useState(false)
  const [menu, setMenu] = useState(null)
  const publishRef = useRef(null)
  const formId = useId()
  const loaded = today !== undefined
  const menuCard = menu !== null && loaded ? today.cards.find(card => card.taskId === menu.taskId) : undefined
  const result = checkin?.result
  const hasResult = Boolean(menuCard && !checkin?.active && result?.resultForTask(menuCard.taskId))

  const menuActive = menuCard && checkin?.active?.taskId === menuCard.taskId
  const menuDraft = menuCard && (menuActive ? checkin.active.saved : checkin?.drafts?.get(menuCard.taskId))
  const canDiscard = Boolean(menuDraft?.generation && !checkin.busy && !(menuActive && checkin.active.stale))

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

  function openTask(card, opener) {
    const reopen = canReopen(card) ? () => result.setHidden(false, { fromCard: true, taskId: card.taskId }) : undefined
    return openCheckin(card, opener, (card, opener) => checkin?.open(card, opener, reopen))
  }

  function reopenResult(card, opener) {
    void result.setHidden(false, { taskId: card.taskId })
    opener.focus({ preventScroll: true })
  }

  function canReopen(card) {
    const snapshot = result?.resultForTask(card.taskId)
    const round = snapshot?.round
    return round && round.date === date && checkinRoundIsFromDay(round, deviceDay) &&
      checkin.active?.taskId !== card.taskId && !checkin.drafts?.has(card.taskId) && !checkin.blocked && !checkin.readError &&
      !(round.restored && card.pending > 0 && !round.rows.some(row =>
        describeResultRow(row, { restored: true, notCreated: snapshot.notCreated }).group === 'pending'))
  }

  function decorate(card) {
    const active = checkin?.active?.taskId === card.taskId
    const draft = active ? checkin.draft : checkin?.drafts?.get(card.taskId)
    const meaningful = draft && (draft.marks.size || draft.excludedGroups.size || draft.changes.size || draft.choice !== DEFAULT_MARK)
    if (!active && !meaningful && !canReopen(card)) return card
    const detail = active ? `點收中｜已標 ${draft.marks.size} 人` :
      meaningful ? `點收到一半，已標 ${draft.marks.size} 人` : '已點收'
    return { ...card, detail, checkedIn: detail === '已點收', label: `${card.title}，${detail}${card.queued ? '，待送' : ''}` }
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
      {(checkin?.blocked || (!checkin?.active && (checkin?.notice || checkin?.readError))) && (
        <p className="ppt-checkin-task-message" role="status">{checkin.notice ||
          (checkin.blocked ? '這個班沒有建成，不能再記' : '這份作業的點收資料暫時讀不到。')}</p>
      )}
      <PublishResult publishRef={publishRef} />
      {loaded && (today.cards.length > 0 || checkin?.voided.length > 0) && (
        <ul className="ppt-work-scroll ppt-today__list" onScroll={handleListScroll}>
          {today.cards.map(card => {
            const Card = checkin?.blocked || checkin?.readError ? CheckinTaskRow : TaskCard
            return <Card key={card.taskId} card={decorate(card)} menuOpen={menuCard?.taskId === card.taskId}
              onOpen={openTask} onToggleMenu={toggleMenu} />
          })}
          {checkin?.voided.map(row => {
            const card = { taskId: row.key.task_id, title: taskName(row.value) }
            return <li key={card.taskId} className="ppt-today-card ppt-checkin-task" data-ppt-task={card.taskId}>
              <button type="button" className="ppt-today-btn ppt-today-card__body" onClick={event => openTask(card, event.currentTarget)}>
                <span className="ppt-today-card__name">{card.title}</span>
                <span className="ppt-today-card__detail">已作廢｜草稿只能捨棄</span>
              </button>
            </li>
          })}
        </ul>
      )}
      {menuCard && <LastCheckinResultMenuContext.Provider value={hasResult ? reopenResult : null}>
        <DiscardCheckinDraftMenuContext.Provider value={canDiscard ? checkin.discardFromMenu : null}>
          <MoreMenu key={JSON.stringify([menuCard.taskId, hasResult, canDiscard])} card={menuCard} opener={menu.opener} onClose={closeMenu} />
        </DiscardCheckinDraftMenuContext.Provider>
      </LastCheckinResultMenuContext.Provider>}
    </>
  )
}
