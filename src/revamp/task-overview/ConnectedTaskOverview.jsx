import { useState } from 'react'
import { appStore, PAGES } from '../app/app-store.js'
import { spreadsheetErrorMessage } from '../export/load-excel.js'
import { showDay } from '../journal/viewed-day.js'
import { STATUS } from '../passport/passport-model.js'
import { openRecordCorrection } from '../today/today-entries.js'
import HistoryResult from '../village-history/HistoryResult.jsx'
import { openTaskVoid } from './open-task-void.js'
import StatusResult from './StatusResult.jsx'
import { TaskLifecycleResult } from './TaskLifecycle.jsx'
import TaskOverview, { OverviewButton } from './TaskOverview.jsx'
import { findTask, useOverview } from './task-overview-data.js'
import { downloadTaskWorkbook } from './task-overview-export.js'
import { MARKS } from './task-overview-model.js'
import { useOverviewStatus } from './use-overview-status.js'
import { useTaskLifecycle } from './use-task-lifecycle.js'

export default function ConnectedTaskOverview({ context, close, destinationTaskId }) {
  const { db, scope, isActive } = context
  const data = useOverview(db, scope)
  const status = useOverviewStatus(context, data)
  const lifecycle = useTaskLifecycle(context, data)
  const [downloadError, setDownloadError] = useState('')
  const target = findTask(data, status.batch?.taskId)
  const actions = {
    ...status,
    busy: status.busy || lifecycle.busy,
    void: (card, opener) => openTaskVoid(card, opener, { nested: true, onRecorded: lifecycle.recorded }),
    restore: card => void lifecycle.restore(card),
    record: (card, opener) => openRecordCorrection({ taskId: card.id, title: card.title }, opener),
    showDay(date) {
      if (!isActive()) return
      showDay(date)
      close()
      appStore.navigateTo(PAGES.work)
    },
    async download(card, opener) {
      setDownloadError('')
      try {
        await downloadTaskWorkbook(data.confirmed, card.id, data.classroomName, opener.closest('[data-ppt-dialog]'))
      } catch (error) {
        if (isActive()) setDownloadError(spreadsheetErrorMessage(error))
      }
    },
  }

  function renderBatch() {
    if (!target || !status.batch) return null
    const selected = target.people.flatMap(person => {
      const snapshot = status.batch.selected.get(person.id)
      return snapshot ? [snapshot] : []
    })
    return <div className="ppt-task-overview__batch">
      <strong>批次：{target.title}，已選 {selected.length} 人</strong>
      <div className="ppt-task-overview__row">
        <OverviewButton onClick={() => status.chooseAll(target, true)}>全選</OverviewButton>
        <OverviewButton onClick={() => status.chooseAll(target, false)}>取消全選</OverviewButton>
        {MARKS.map(mark => <OverviewButton key={mark} disabled={!selected.length || actions.busy || Boolean(data.writeReason) || data.notCreated}
          onClick={() => void status.mark(target, selected, mark)}>{STATUS[mark]}</OverviewButton>)}
        <OverviewButton onClick={() => status.cancelBatch(true)}>取消</OverviewButton>
      </div>
    </div>
  }

  return <TaskOverview data={data} actions={actions} renderBatch={renderBatch} batch={status.batch}
    restricted={status.restricted} focusSelection={status.focusSelection} destinationTaskId={destinationTaskId} results={<>
      <StatusResult result={status.result} card={status.card} error={status.error} busy={actions.busy}
        outcomes={status.outcomes} restores={status.restores} onRestore={event => void status.restore(event.currentTarget)}
        onLocate={status.locate} onClose={status.dismiss} />
      <HistoryResult actions={status.legacy} onClose={status.legacy.closeResult} />
      <TaskLifecycleResult lifecycle={lifecycle} />
      {downloadError && <p role="alert">{downloadError}</p>}
    </>} />
}
