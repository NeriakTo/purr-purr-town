import { useEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { showDay, useViewedDay } from '../journal/viewed-day.js'
import { getPublishResult, readPublishStatus, setPublishResult, subscribePublishResult } from './publish-result.js'
import { taskDeadlineResult } from './today-model.js'
import './publish-result.css'

const EMPTY = () => null
const STATUS_TEXT = {
  pending: '發布待送',
  committed: '已發布',
  attention: '需要處理',
  awaiting_result: '發布結果待確認',
}

function TaskResult({ message, deadline, dismiss, className, liveClassName }) {
  return (
    <>
      {typeof document !== 'undefined' && createPortal(
        <div className={liveClassName} role="status" aria-atomic="true">
          {message}{deadline && `。${deadline.deadline}`}
        </div>, document.body,
      )}
      {message && (
        <div className={className}>
          <div className="ppt-publish-result__text">
            <strong>{message}</strong>
            {deadline && <small>{deadline.deadline}</small>}
          </div>
          {deadline && <button type="button" className="ppt-today-btn ppt-today-btn--primary" onClick={() => {
            showDay(deadline.dueOn)
            dismiss()
          }}>{deadline.jumpLabel}</button>}
          <button type="button" className="ppt-today-btn" onClick={dismiss}>關掉</button>
        </div>
      )}
    </>
  )
}

export function EditDeadlineResult({ result, dismiss }) {
  const { db, scope, login } = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState)
  const { date, today } = useViewedDay()
  const active = result && result.db === db && result.scope === scope && login?.accountId === scope?.accountId
  const deadline = active ? taskDeadlineResult(result.dueOn, date, today) : null
  return <TaskResult message={deadline ? `已改期限：${result.name}` : ''} deadline={deadline} dismiss={dismiss}
    className="ppt-task-deadline-result" liveClassName="ppt-task-deadline-announcement" />
}

export default function PublishResult({ publishRef }) {
  const { db, scope, login, dataVersion } = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState)
  const { date, today } = useViewedDay()
  const active = scope && login?.accountId === scope.accountId && db
  const result = useSyncExternalStore(
    subscribePublishResult,
    () => active ? getPublishResult(db, scope) : null,
    EMPTY,
  )

  useEffect(() => {
    if (!result || result.status === 'committed' || result.status === 'attention') return undefined
    let listening = true
    function update(status) {
      if (listening && status !== result.status && getPublishResult(db, scope) === result) {
        setPublishResult(db, scope, { ...result, status })
      }
    }
    const stop = getSyncRuntime()?.subscribeReceipt(event => {
      if (event.accountId === scope.accountId && event.classId === scope.classId &&
          event.op_id === result.opId && event.type === 'task.create') update('committed')
    })
    readPublishStatus(db, scope, result).then(update, () => {})
    return () => {
      listening = false
      stop?.()
    }
  }, [db, scope, dataVersion, result])

  function dismiss() {
    setPublishResult(db, scope, null)
    publishRef.current?.focus()
  }

  const message = result ? `${STATUS_TEXT[result.status]}：${result.name}` : ''
  const deadline = result && ['pending', 'committed'].includes(result.status)
    ? taskDeadlineResult(result.dueOn, date, today) : null
  return <TaskResult message={message} deadline={deadline} dismiss={dismiss}
    className="ppt-publish-result" liveClassName="ppt-publish-announcement" />
}
