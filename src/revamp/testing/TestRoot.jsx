import { useEffect, useState, useSyncExternalStore } from 'react'
import { LoadingScreen } from '../app/LoadingScreen.jsx'
import { useAppState, useDialogStack } from '../app/use-app.js'
import StudentMode from '../student-mode/StudentMode.jsx'
import { demoClassId } from './demo/demo-class.js'
import { initialDemoEntry, observeDemoCancellation, observeDemoStudentMode, observeDemoStudentProposals } from './hooks/demo-class.js'
import { consumeDemoFault } from './demo/demo-v33.js'
import { hasStudentFault, V33RenderFault } from './hooks/v33.js'
import { installTestHooks } from './install.js'
import { studentModeMount } from './student-mode-mount.js'

installTestHooks(window)
const demoFault = consumeDemoFault(window.location, window.history)

export default function TestRoot({ renderTeacher }) {
  const open = useSyncExternalStore(studentModeMount.subscribe, studentModeMount.isOpen)
  const { db, status, scope, login, enteringClass } = useAppState()
  const hasDialogs = useDialogStack().length > 0
  const [preparingEntry, setPreparingEntry] = useState(Boolean(initialDemoEntry))
  useEffect(observeDemoStudentMode, [])
  useEffect(() => observeDemoCancellation(db, scope), [db, scope])
  useEffect(() => observeDemoStudentProposals(db, scope), [db, scope])
  useEffect(() => {
    if (!initialDemoEntry) return undefined
    let active = true
    void initialDemoEntry.then(() => { if (active) setPreparingEntry(false) })
    return () => { active = false }
  }, [])
  if (demoFault || (open && hasStudentFault())) return <V33RenderFault />
  if (open) return <StudentMode scope={scope} onExit={studentModeMount.onExit} />
  return <>
    {renderTeacher({ preparingEntry, localClassId: demoClassId(login) })}
    {preparingEntry && status === 'ready' && !scope && !enteringClass && !hasDialogs && <LoadingScreen />}
  </>
}
