import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { Fragment, useCallback, useId, useRef, useState } from 'react'
import { useProjectedRows } from '../app/use-app.js'
import { describeResultRow } from '../checkin-result/result-model.js'
import { meaningfulCheckinDraft } from '../checkin/checkin-model.js'
import CorrectionTracking from '../correction/CorrectionTracking.jsx'
import { useViewedDay } from '../journal/viewed-day.js'
import { projectors } from '../ops/index.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { TodayTaskLifecycleResult } from '../task-overview/TaskLifecycle.jsx'
import Icon from '../ui/Icon.jsx'
import { taskTypeTone } from '../ui/task-type-tone.js'
import MoreMenu from './MoreMenu.jsx'
import PublishForm from './PublishForm.jsx'
import PublishResult, { EditDeadlineResult } from './PublishResult.jsx'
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
export default function TodayTasks({ checkin, taskCheckin } = {}) {
  const today = useTodayTasks()
  const { date } = useViewedDay()
  const reason = useClassWritePolicy()?.reason
  const projected = useProjectedRows(projectors)
  const [voidResult, setVoidResult] = useState(null)
  const [editResult, setEditResult] = useState(null)
  const [formOpen, setFormOpen] = useState(false)
  const [menu, setMenu] = useState(null)
  const [trackingByTask, setTrackingByTask] = useState(new Map())
  const publishRef = useRef(null)
  const headingRef = useRef(null)
  const formId = useId()
  const loaded = today !== undefined
  const menuCard = menu !== null && loaded ? today.cards.find(card => card.taskId === menu.taskId) : undefined
  const menuActive = menuCard && checkin?.active?.taskId === menuCard.taskId
  const menuDraft = menuCard && (menuActive ? checkin.active.saved : checkin?.drafts?.get(menuCard.taskId))
  const hasResult = Boolean(menuCard && !checkin?.active && (reason || !meaningfulCheckinDraft(menuDraft)) && canReopen(menuCard, true))
  const canDiscard = Boolean(menuDraft?.generation && !checkin.busy && !(menuActive && checkin.active.stale))
  const menuTrackingOpen = trackingByTask.get(menuCard?.taskId) === true
  const menuTrackingAvailable = Boolean(menuCard && projected?.rows.some(row =>
    row.entity === 'correction' && row.value?.task_id === menuCard.taskId))

  // 選單那張卡不見了（例如作廢）就把選單關掉。
  if (menu !== null && loaded && menuCard === undefined) setMenu(null)
  if (editResult?.dueOn === date) setEditResult(null)

  const closeMenu = useCallback(() => setMenu(null), [])

  function toggleMenu(card, opener) {
    const scrollTop = opener.closest('.ppt-today__list').scrollTop
    setMenu(current => (current?.taskId === card.taskId ? null : { taskId: card.taskId, opener, scrollTop }))
  }

  function setTracking(taskId, open) {
    setTrackingByTask(previous => new Map(previous).set(taskId, open))
  }

  // 捲動卡片清單時關選單；焦點在選單裡時還給「更多」（不捲動畫面）。
  function handleListScroll(event) {
    // 捲到「更多」才點開時，之前的捲動事件可能在選單開啟後才送達。
    if (menu === null || event.currentTarget.scrollTop === menu.scrollTop) return
    if (document.activeElement?.closest('.ppt-today-menu')) menu.opener.focus({ preventScroll: true })
    setMenu(null)
  }

  function cancelForm() {
    setFormOpen(false)
    focusAfterWrite()
  }

  function focusAfterWrite() {
    const target = publishRef.current?.disabled ? headingRef.current : publishRef.current
    target?.focus({ preventScroll: true })
  }

  function openTask(card, opener) {
    return openCheckin(card, opener, taskCheckin?.open)
  }

  function reopenResult(card, opener) {
    opener.focus({ preventScroll: true })
    void taskCheckin?.open(card, opener, { viewOnly: true })
  }

  function canReopen(card, allowUnknown = false) {
    const snapshot = taskCheckin?.result.resultForTask(card.taskId) ?? taskCheckin?.knownForTask(card.taskId)
    const round = snapshot?.round
    if (checkin?.readError || checkin?.active?.taskId === card.taskId) return false
    const availability = checkin?.taskAvailability(card.taskId)
    return round ? !(round.restored && availability?.canMark && !round.rows.some(row =>
        describeResultRow(row, { restored: true, notCreated: snapshot.notCreated }).group === 'pending'))
      : Boolean(allowUnknown && availability?.hasRows && !availability.canMark)
  }

  function decorate(card) {
    const active = checkin?.active?.taskId === card.taskId
    const draft = active ? checkin.draft : checkin?.drafts?.get(card.taskId)
    const meaningful = meaningfulCheckinDraft(draft)
    if (!active && !meaningful && !canReopen(card)) return card
    const detail = active ? `點收中｜已標 ${draft.marks.size} 人` :
      meaningful ? `點收到一半，已標 ${draft.marks.size} 人` : '已點收'
    return { ...card, due: null, detail, checkedIn: detail === '已點收', label: `${card.title}，${detail}${card.queued ? '，待送' : ''}` }
  }

  return (
    <>
      <div className="ppt-today__title ppt-look-panel__head">
        <h2 className="ppt-today__heading ppt-look-panel__title" ref={headingRef} tabIndex={reason ? -1 : undefined}>
          <Icon src={TODAY_ICON.src} src2x={TODAY_ICON.src2x} size={TODAY_ICON.size} />今日任務
        </h2>
        <button
          type="button"
          className="ppt-look-icon-btn ppt-today__projection"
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
        className="ppt-look-btn ppt-look-btn--primary ppt-look-btn--lg ppt-today__publish"
        aria-expanded={formOpen}
        aria-controls={formOpen ? formId : undefined}
        disabled={!loaded || Boolean(reason)}
        onClick={() => setFormOpen(open => !open)}
      >
        <LineIcon name="plus" />
        <span>發布新任務</span>
      </button>
      {loaded && formOpen && <PublishForm id={formId} defaults={today.form} writeReason={reason} onCancel={cancelForm} />}
      {(reason || checkin?.blocked || (!checkin?.active && (checkin?.notice || checkin?.readError))) && (
        <p className="ppt-checkin-task-message" role="status">{checkin?.notice || reason ||
          (checkin?.blocked ? '這個班沒有建成，不能再記' : '這份作業的點收資料暫時讀不到。')}</p>
      )}
      <PublishResult publishRef={publishRef} />
      <EditDeadlineResult result={editResult} dismiss={() => {
        setEditResult(null)
        focusAfterWrite()
      }} />
      {voidResult && <TodayTaskLifecycleResult key={voidResult.operation.op_id} record={voidResult}
        dismiss={() => setVoidResult(null)} />}
      {loaded && (today.cards.length > 0 || checkin?.voided.length > 0) && (
        <ul className="ppt-work-scroll ppt-today__list" onScroll={handleListScroll}>
          {today.cards.map(card => {
            return <Fragment key={card.taskId}>
              <TaskCard card={decorate(card)} menuOpen={menuCard?.taskId === card.taskId}
                disabled={Boolean(reason || checkin?.blocked || checkin?.readError)}
                busy={taskCheckin?.loadingTask === card.taskId} onOpen={openTask} onToggleMenu={toggleMenu} />
              {trackingByTask.has(card.taskId) && <li hidden={!trackingByTask.get(card.taskId)}>
                <CorrectionTracking taskId={card.taskId} rows={projected?.rows} />
              </li>}
            </Fragment>
          })}
          {checkin?.voided.map(row => {
            const card = { taskId: row.key.task_id, title: taskName(row.value), voided: true }
            return <li key={card.taskId} className="ppt-today-card ppt-checkin-task" data-ppt-task={card.taskId} data-voided
              style={{ '--task-type-tone': taskTypeTone(row.value.task_type) }}>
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
          <MoreMenu key={JSON.stringify([menuCard.taskId, hasResult, canDiscard])}
            card={{ ...menuCard, onCorrectionRecorded: () => setTracking(menuCard.taskId, true),
              focusAfterEdit: focusAfterWrite,
              onDeadlineChanged: setEditResult,
              onVoidRecorded: record => {
                setVoidResult(record)
                requestAnimationFrame(() => {
                  if (!menu.opener.isConnected && !document.querySelector('[data-ppt-dialog]')) {
                    focusAfterWrite()
                  }
                })
              },
            }}
            writeReason={reason} opener={menu.opener} onClose={closeMenu} trackingOpen={menuTrackingOpen}
            trackingAvailable={menuTrackingAvailable} onToggleTracking={() => setTracking(menuCard.taskId, !menuTrackingOpen)} />
        </DiscardCheckinDraftMenuContext.Provider>
      </LastCheckinResultMenuContext.Provider>}
    </>
  )
}
