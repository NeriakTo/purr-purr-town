import { useEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { showDay, useViewedDay } from '../journal/viewed-day.js'
import { getPublishResult, readPublishStatus, setPublishResult, subscribePublishResult } from './publish-result.js'
import './publish-result.css'

const EMPTY = () => null
const STATUS_TEXT = {
  pending: '發布待送',
  committed: '已發布',
  attention: '需要處理',
  awaiting_result: '發布結果待確認',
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
  const due = result && result.dueOn.slice(5).split('-').map(Number).join('/')
  const canJump = result && date !== result.dueOn && ['pending', 'committed'].includes(result.status)
  const deadline = canJump ? `截止 ${due}${date === today ? '，今天的任務裡看不到' : ''}` : ''
  return (
    <>
      {typeof document !== 'undefined' && createPortal(
        <div className="ppt-publish-announcement" role="status" aria-atomic="true">
          {message}{deadline && `。${deadline}`}
        </div>, document.body,
      )}
      {result && (
        <div className="ppt-publish-result">
          <div className="ppt-publish-result__text">
            <strong>{message}</strong>
            {deadline && <small>{deadline}</small>}
          </div>
          {canJump && <button type="button" className="ppt-today-btn ppt-today-btn--primary" onClick={() => {
            showDay(result.dueOn)
            dismiss()
          }}>{`跳到 ${due}`}</button>}
          <button type="button" className="ppt-today-btn" onClick={dismiss}>關掉</button>
        </div>
      )}
    </>
  )
}
