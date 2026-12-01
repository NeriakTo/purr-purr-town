import { useSyncExternalStore } from 'react'
import { useAppState } from '../app/use-app.js'
import StudentMode from '../student-mode/StudentMode.jsx'
import { consumeDemoFault } from './demo/demo-v33.js'
import { hasStudentFault, V33RenderFault } from './hooks/v33.js'
import { installTestHooks } from './install.js'
import { studentModeMount } from './student-mode-mount.js'

installTestHooks(window)
const demoFault = consumeDemoFault(window.location, window.history)

export default function TestRoot({ renderTeacher }) {
  const open = useSyncExternalStore(studentModeMount.subscribe, studentModeMount.isOpen)
  const { scope } = useAppState()
  if (demoFault || (open && hasStudentFault())) return <V33RenderFault />
  if (open) return <StudentMode scope={scope} onExit={studentModeMount.onExit} />
  return renderTeacher()
}
