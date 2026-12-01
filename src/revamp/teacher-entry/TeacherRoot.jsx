import App from '../App.jsx'
import { useAppState, useDialogStack } from '../app/use-app.js'
import DialogLayer from '../ui/DialogLayer.jsx'
import TeacherEntry from './TeacherEntry.jsx'

export default function TeacherRoot({ localClassId, preparingEntry = false }) {
  const { status, db, login, scope } = useAppState()
  const hasDialogs = useDialogStack().length > 0
  if (status !== 'ready' || preparingEntry) return <App />
  if (login && scope?.accountId === login.accountId) {
    return <App key={`${scope.accountId}:${scope.classId}`} />
  }

  return <div className="ppt-app" data-app-status={status}>
    <div className="ppt-shell" inert={hasDialogs}>
      <main className="ppt-pages" tabIndex={-1}>
        <TeacherEntry db={db} login={login} localClassId={localClassId} />
      </main>
    </div>
    <DialogLayer />
  </div>
}
