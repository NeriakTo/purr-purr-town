import { useSyncExternalStore } from 'react'
import { useAppState } from '../app/use-app.js'
import StudentMode from '../student-mode/StudentMode.jsx'
import { installTestHooks } from './install.js'
import { studentModeMount } from './student-mode-mount.js'

installTestHooks(window)

export default function TestRoot({ renderTeacher }) {
  const open = useSyncExternalStore(studentModeMount.subscribe, studentModeMount.isOpen)
  const { scope } = useAppState()
  if (open) return <StudentMode scope={scope} onExit={studentModeMount.onExit} />
  return renderTeacher()
}
