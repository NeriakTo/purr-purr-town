import CorrectionTracking from '../correction/CorrectionTracking.jsx'
import { openVillagerPassport } from '../passport/open-passport.js'
import { correctionLabel } from './task-overview-model.js'

export default function TaskOverviewCorrections({ data, ended }) {
  const { overview, rows, notCreated } = data
  if (ended) {
    if (!overview.ended.length) return <p>目前沒有訂正</p>
    return <div className="ppt-task-overview__list">
      {overview.ended.map(round => {
        const name = round.person && [round.person.seat, '號', round.person.name].join(' ')
        return <article className="ppt-task-overview__card" key={round.id}>
          <h3>{round.title}</h3>
          <div className="ppt-task-overview__row">
            <span>第 {round.round} 輪</span>
            <span>{correctionLabel(round.status)}</span>
            {round.status === 'confirmed' && name
              ? <button type="button" className="ppt-button" onClick={event => openVillagerPassport(
                { studentId: round.studentId, title: name }, event.currentTarget, { correctionId: round.id },
              )}>{name}</button>
              : name && <span>{name}</span>}
          </div>
        </article>
      })}
    </div>
  }
  const taskIds = [...new Set(rows.filter(row => row.entity === 'correction')
    .map(row => row.value?.task_id))]
    .filter(id => overview.active.some(card => card.id === id))
  return taskIds.length
    ? <fieldset disabled={notCreated} className="ppt-task-overview__corrections">
      {taskIds.map(id => <CorrectionTracking key={id} taskId={id} rows={rows} />)}
    </fieldset>
    : <p>目前沒有訂正</p>
}
