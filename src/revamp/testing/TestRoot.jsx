import { useEffect, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { LoadingScreen } from '../app/LoadingScreen.jsx'
import { useAppState, useDialogStack } from '../app/use-app.js'
import { BackupTransportContext } from '../settings/backup-transport.js'
import StudentMode from '../student-mode/StudentMode.jsx'
import { createBackupTransport } from './demo/demo-backup.js'
import { demoClassId } from './demo/demo-class.js'
import { initialDemoEntry, observeDemoCancellation, observeDemoStudentMode } from './hooks/demo-class.js'
import { observeDemoClassCreation } from './demo/demo-create-class.js'
import { consumeDemoFault } from './demo/demo-v33.js'
import { hasStudentFault, V33RenderFault } from './hooks/v33.js'
import { installTestHooks } from './install.js'
import { studentModeMount } from './student-mode-mount.js'

installTestHooks(window)
const demoFault = consumeDemoFault(window.location, window.history)

function observeDemoLogout() {
  let previous = appStore.getState()
  return appStore.subscribe(() => {
    const current = appStore.getState()
    if (current.logoutVersion !== previous.logoutVersion && demoClassId(previous.login)) {
      const url = new URL(window.location.href)
      if (url.searchParams.get('demo') === '1') {
        url.searchParams.delete('demo')
        url.searchParams.delete('scenario')
        window.history.replaceState(window.history.state, '', url)
      }
    }
    previous = current
  })
}

export default function TestRoot({ renderTeacher }) {
  const open = useSyncExternalStore(studentModeMount.subscribe, studentModeMount.mode)
  const { db, status, scope, login, enteringClass } = useAppState()
  const hasDialogs = useDialogStack().length > 0
  const [preparingEntry, setPreparingEntry] = useState(Boolean(initialDemoEntry))
  useEffect(observeDemoStudentMode, [])
  useEffect(observeDemoLogout, [])
  useEffect(() => observeDemoCancellation(db, scope), [db, scope])
  useEffect(() => observeDemoClassCreation(db, login), [db, login])
  useEffect(() => {
    if (!initialDemoEntry) return undefined
    let active = true
    void initialDemoEntry.then(() => { if (active) setPreparingEntry(false) })
    return () => { active = false }
  }, [])
  if (demoFault || (open && hasStudentFault())) return <V33RenderFault />
  if (open) return <StudentMode scope={open} onExit={studentModeMount.onExit} />
  return <BackupTransportContext.Provider value={createBackupTransport}>
    {renderTeacher({ preparingEntry, localClassId: demoClassId(login) })}
    {preparingEntry && status === 'ready' && !scope && !enteringClass && !hasDialogs && <LoadingScreen />}
  </BackupTransportContext.Provider>
}
