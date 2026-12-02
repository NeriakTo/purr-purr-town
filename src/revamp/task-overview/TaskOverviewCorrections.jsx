import CorrectionTracking from '../correction/CorrectionTracking.jsx'

export default function TaskOverviewCorrections({ data, ended }) {
  const { overview, rows, notCreated } = data
  if (ended) {
    if (!overview.ended.length) return <p>目前沒有訂正</p>
    const endedByTask = new Map()
    for (const round of overview.ended) {
      if (!endedByTask.has(round.taskId)) endedByTask.set(round.taskId, new Set())
      endedByTask.get(round.taskId).add(round.id)
    }
    return <fieldset disabled={notCreated} className="ppt-task-overview__list">
      {[...endedByTask].map(([id, endedIds]) => <CorrectionTracking key={id} taskId={id} rows={rows} endedIds={endedIds} />)}
    </fieldset>
  }
  const historicalReturns = new Set(overview.ended.filter(round => round.status === 'returned').map(round => round.id))
  const trackingRows = rows.filter(row => row.entity !== 'correction' || !historicalReturns.has(row.key.correction_id))
  const taskIds = [...new Set(rows.filter(row => row.entity === 'correction')
    .map(row => row.value?.task_id))]
    .filter(id => overview.active.some(card => card.id === id))
  return taskIds.length
    ? <fieldset disabled={notCreated} className="ppt-task-overview__corrections">
      {taskIds.map(id => <div key={id}>
        <CorrectionTracking taskId={id} rows={trackingRows} hideEnded />
        {overview.ongoing.filter(round => round.taskId === id && round.overdue && round.person).map(round =>
          <small key={round.id}>{round.person.seat} 號 {round.person.name} · 逾期</small>)}
      </div>)}
    </fieldset>
    : <p>目前沒有訂正</p>
}
