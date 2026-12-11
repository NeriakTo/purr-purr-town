import { compareCorrectionSeatNumbers } from '../correction/correction-model.js'
import CorrectionTracking from '../correction/CorrectionTracking.jsx'

export default function TaskOverviewCorrections({ data, ended }) {
  const { overview, rows } = data
  if (ended) {
    if (!overview.ended.length) return <p>目前沒有訂正</p>
    const endedByTask = new Map()
    for (const round of overview.ended) {
      if (!endedByTask.has(round.taskId)) endedByTask.set(round.taskId, new Set())
      endedByTask.get(round.taskId).add(round.id)
    }
    return <div className="ppt-task-overview__list">
      {[...endedByTask].map(([id, endedIds]) => <CorrectionTracking key={id} taskId={id} rows={rows} endedIds={endedIds} />)}
    </div>
  }
  const historicalReturns = new Set(overview.ended.filter(round => round.status === 'returned').map(round => round.id))
  const trackingRows = rows.filter(row => row.entity !== 'correction' || !historicalReturns.has(row.key.correction_id))
  const taskIds = [...new Set(rows.filter(row => row.entity === 'correction')
    .map(row => row.value?.task_id))]
    .filter(id => overview.active.some(card => card.id === id))
  return taskIds.length
    ? <div className="ppt-task-overview__corrections">
      {taskIds.map(id => <div key={id}>
        <CorrectionTracking taskId={id} rows={trackingRows} hideEnded />
        {overview.ongoing.filter(round => round.taskId === id && round.overdue && round.person)
          .sort((a, b) => compareCorrectionSeatNumbers(a.person.seat, b.person.seat) ||
            (a.person.seat == null && b.person.seat == null ? String(a.studentId).localeCompare(String(b.studentId)) : 0))
          .map(round => <small key={round.id}>{round.person.seat != null && `${round.person.seat} 號 `}{round.person.name} · 逾期</small>)}
      </div>)}
    </div>
    : <p>目前沒有訂正</p>
}
