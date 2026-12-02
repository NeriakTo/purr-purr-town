import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import App from '../App.jsx'
import { useAppState } from '../app/use-app.js'
import StudentModeGate from '../student-mode/StudentModeGate.jsx'
import TeacherEntry from './TeacherEntry.jsx'

export default function TeacherRoot(options) {
  return <StudentModeGate><TeacherWorkspace {...options} /></StudentModeGate>
}

function TeacherWorkspace({ localClassId, preparingEntry = false }) {
  const { status, db, login, scope, logoutVersion, classClearVersion } = useAppState()
  const [pageHost, setPageHost] = useState(null)
  // 沿用班務頁面區和視窗層，離班關窗時焦點仍有同一個落點。
  useLayoutEffect(() => {
    const host = document.querySelector('.ppt-app main.ppt-pages')
    let active = true
    queueMicrotask(() => {
      if (active) setPageHost(host)
    })
    return () => { active = false }
  }, [])
  const inClass = login && scope?.accountId === login.accountId
  const showEntry = status === 'ready' && !preparingEntry && !inClass

  return <>
    <App />
    {pageHost && showEntry && createPortal(<TeacherEntry db={db} login={login} localClassId={localClassId}
      focusLogin={logoutVersion > 0} focusPicker={classClearVersion} />, pageHost)}
  </>
}
