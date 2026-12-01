import { useEffect, useState } from 'react'
import { closeDialog, openDialog } from '../app/dialog-stack.js'
import { useAppState, useConfirmedRows } from '../app/use-app.js'
import { deliveryBanner, waitingConnection } from '../status/sync-rules.js'
import SyncBanner from '../ui/SyncBanner.jsx'
import { readDeliveryIssues } from './delivery-issues.js'
import './sync-notices.css'

export function WaitingConnection({ summary }) {
  const label = waitingConnection(summary)
  return label && <span className="ppt-waiting-connection" data-sync-kind="offline" role="status">
    <span aria-hidden="true">⊘</span> {label}
  </span>
}

function IssueDetails({ scope, issues, onClose }) {
  const { scope: current, login } = useAppState()
  const students = useConfirmedRows('student')
  const tasks = useConfirmedRows('task')
  const matches = login?.accountId === scope.accountId &&
    current?.accountId === scope.accountId && current.classId === scope.classId
  useEffect(() => { if (!matches) onClose() }, [matches, onClose])
  if (!matches) return null

  return <>
    <ul className="ppt-delivery-details" tabIndex={0}>
      {issues.map(({ opId, studentId, taskId, operation, reason }) => {
        const student = students?.find(row => row.key.student_id === studentId)?.value
        const task = tasks?.find(row => row.key.task_id === taskId)?.value
        return <li key={opId}>
          {[student?.name ?? (studentId && '學生資料已無法顯示'), task?.title, operation, reason].filter(Boolean).join(' · ')}
        </li>
      })}
    </ul>
    <button type="button" className="ppt-button" onClick={onClose}>知道了</button>
  </>
}

export default function SyncNotices({ summary }) {
  const { db, scope, dataVersion, reloginAction } = useAppState()
  const [snapshot, setSnapshot] = useState(null)
  useEffect(() => {
    let current = true
    readDeliveryIssues(db, scope).then(
      issues => { if (current) setSnapshot({ scope, issues }) },
      () => { if (current) setSnapshot(null) },
    )
    return () => { current = false }
  }, [db, scope, dataVersion])

  const issues = snapshot?.scope === scope ? snapshot.issues : []
  const banner = deliveryBanner(summary, issues.length > 0)
  if (!banner) return null

  function handleAction(action, opener) {
    if (action === 'relogin') {
      reloginAction(opener)
      return
    }
    const close = () => closeDialog(id)
    const id = openDialog({
      title: '查看詳情', key: 'delivery-issues', returnFocus: opener,
      content: <IssueDetails scope={scope} issues={issues} onClose={close} />,
    })
  }

  return <SyncBanner banner={banner} onAction={handleAction} />
}
