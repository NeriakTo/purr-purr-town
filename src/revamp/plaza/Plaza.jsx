import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useLayoutEffect, useRef } from 'react'
import { formatDeviceDate, machineDate } from '../map/today.js'
import Icon from '../ui/Icon.jsx'
import { openVillagerPassport } from '../passport/open-passport.js'
import Fold from './Fold.jsx'
import LineIcon from './LineIcon.jsx'
import PlazaCounts from './PlazaCounts.jsx'
import { openAddVillager, openPassport } from './plaza-entries.js'
import { PLAZA_ICON } from './plaza-icons.js'
import { ALL_ASSIGNED, hasAssignedStatus } from '../read/task-assignments.js'
import { plazaTaskIsQueued, plazaTaskStatus } from './plaza-model.js'
import { ratePercent } from '../work/completion-rate.js'
import { taskName } from '../today/today-model.js'
import Squad from './Squad.jsx'
import { usePlaza } from './use-plaza.js'
import VillagerCard from './VillagerCard.jsx'
import './plaza.css'

// 村民廣場（工作畫面第三欄）：由上到下是標題列（左邊名稱、右邊五格）、各小隊、待分配、
// 「在家自學 N 人」與「轉出與封存 N 人」兩條收合列。讀到資料之前只畫標題列的名稱，不畫數字與卡片。
function Unassigned({ cards, onOpenCard, showAdd, writePolicy, addGroups }) {
  if (!cards.length && !showAdd) return null
  const writeReason = writePolicy?.reason
  return (
    <div className="ppt-plaza-unassigned">
      <div className="ppt-plaza-unassigned__head">
        <h3 className="ppt-plaza-unassigned__name">待分配</h3>
        <span className="ppt-plaza-unassigned__count">{`${cards.length} 人`}</span>
      </div>
      {showAdd && writeReason && <p role="status">{writeReason}</p>}
      <div className="ppt-plaza-grid">
        {cards.map(card => <VillagerCard key={card.studentId} card={card} onOpen={onOpenCard} />)}
        {showAdd && <button type="button" className="ppt-plaza-add" title="新增村民"
          disabled={!writePolicy || Boolean(writeReason)}
          onClick={event => openAddVillager(event.currentTarget, addGroups, writePolicy)}>
          <LineIcon name="plus" />
          <span>新增村民</span>
        </button>}
      </div>
    </div>
  )
}

export default function Plaza({ resultRound, overview, children } = {}) {
  const writePolicy = useClassWritePolicy()
  const plaza = usePlaza(overview?.taskId)
  const currentTask = overview && plaza?.taskStatuses.tasks.get(overview.taskId)
  const task = overview ?? resultRound
  const roundDay = !task?.date && !overview && Number.isFinite(resultRound?.createdAt)
    ? machineDate(formatDeviceDate(new Date(resultRound.createdAt))) : null
  const date = (task?.date ?? roundDay)?.slice(5).split('-').map(Number).join('/')
  const root = useRef(null)
  const mobileFocus = overview?.taskId ?? (resultRound?.registeredSeq ? resultRound.roundId : null)
  useLayoutEffect(() => {
    if (mobileFocus && window.matchMedia('(max-width: 610px)').matches) {
      root.current?.scrollIntoView({ block: 'start' })
    }
  }, [mobileFocus])
  function resultCard(card) {
    const status = plazaTaskStatus(plaza.taskStatuses, task.taskId, card.studentId)
    return { ...card, taskStatus: status, checkinResult: Boolean(resultRound && !overview),
      taskQueued: overview && plazaTaskIsQueued(plaza.taskStatuses, task.taskId, card.studentId) }
  }
  function resultSquad(squad) {
    const cards = squad.cards.map(resultCard)
    const counted = cards.filter(({ taskStatus }) => hasAssignedStatus(taskStatus) && !['leave', 'exempt'].includes(taskStatus)).length
    const onTime = cards.filter(({ taskStatus }) => taskStatus === 'on_time').length
    const ratio = counted ? onTime / counted : 0
    return { ...squad, cards, ratio, percent: ratePercent(ratio), allOnTime: ratio === 1 }
  }
  const onOpenCard = task ? (card, opener) => openVillagerPassport(card, opener,
    { taskId: hasAssignedStatus(card.taskStatus) ? task.taskId : undefined }) : openPassport
  const missing = overview && !overview.hasRows
  return (
    <div ref={root} className="ppt-plaza ppt-look-panel" data-checkin-round={resultRound?.roundId} data-task-overview={overview?.taskId}>
      <div className="ppt-plaza__title ppt-look-panel__head">
        <h2 className="ppt-plaza__heading ppt-look-panel__title"><Icon src={PLAZA_ICON.src} src2x={PLAZA_ICON.src2x} size={PLAZA_ICON.size} />村民廣場</h2>
        {task ? <div className="ppt-plaza__result-task"><strong>{overview && '現況｜'}{currentTask ? taskName(currentTask.value) : task.title}</strong>
          {date && <span>{overview ? [`截止 ${date}`, plaza?.assignment === ALL_ASSIGNED ? null : plaza?.assignment].filter(Boolean).join('｜') : date}</span>}</div> :
          plaza !== undefined && <PlazaCounts counts={plaza.counts} />}
        {overview && <button type="button" className="ppt-button" onClick={overview.close}>關掉</button>}
      </div>
      {missing && <div className="ppt-plaza__overview-error">
        <p role="status">離線，讀不到作業狀態。</p>
        <button type="button" className="ppt-button" onClick={overview.retry}>重試</button>
      </div>}
      {!missing && plaza !== undefined && (
        <>
          <div className="ppt-work-scroll ppt-plaza__scroll">
            <div className="ppt-plaza__areas">
              {plaza.squads.map(squad => <Squad key={squad.code} squad={task ? resultSquad(squad) : squad} onOpenCard={onOpenCard} />)}
              <Unassigned writePolicy={writePolicy} addGroups={plaza.addGroups} cards={task ? plaza.unassigned.map(resultCard) : plaza.unassigned}
                onOpenCard={onOpenCard} showAdd={!overview} />
              <div className="ppt-plaza__folds">
                <Fold label="在家自學" cards={task ? plaza.homeStudy.map(resultCard) : plaza.homeStudy} onOpenCard={onOpenCard} />
                <Fold label="轉出與封存" cards={task ? plaza.departed.map(resultCard) : plaza.departed} onOpenCard={onOpenCard} />
              </div>
            </div>
          </div>
        </>
      )}
      {children}
    </div>
  )
}
