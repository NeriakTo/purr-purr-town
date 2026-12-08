import { useEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { SeatingEditor } from './SeatingEditor.jsx'
import { exportSeating, printSeating } from './seating-export.js'
import { readSeating, saveSeating } from './seating-write.js'

export function ConnectedSeating({ db, scope, isActive, registerClose, originalChanges }) {
  const { dataVersion } = useAppState()
  const [snapshot, setSnapshot] = useState(null)
  const [readFailed, setReadFailed] = useState(false)
  const receipts = useRef(new Map())
  const exportHost = useRef(null)

  useEffect(() => getSyncRuntime()?.subscribeReceipt(event => {
    if (event.type === 'seating.save' && event.accountId === scope.accountId && event.classId === scope.classId) {
      receipts.current.set(event.op_id, {
        ...event, status: 'committed', code: event.result?.noop ? 'NOOP' : 'OK',
      })
    }
  }), [scope])

  useEffect(() => {
    let active = true
    readSeating(db, scope).then(next => {
      if (!active || !isActive()) return
      if (!next?.base) setReadFailed(true)
      else {
        setSnapshot(next)
        setReadFailed(false)
      }
    }).catch(() => { if (active && isActive()) setReadFailed(true) })
    return () => { active = false }
  }, [db, scope, dataVersion, isActive])

  if (!snapshot) return readFailed
    ? <p className="ppt-seating__read-error" role="alert">座位表讀取失敗，請再開一次</p> : null

  return <>
    <span hidden ref={exportHost} />
    <SeatingEditor first={snapshot.base} students={snapshot.students} reservedStudents={snapshot.reservedStudents}
      notCreated={snapshot.notCreated} writeReason={snapshot.writeReason}
      registerClose={registerClose} isActive={isActive} readFailed={readFailed} originalChanges={originalChanges}
      onReload={async () => {
        const latest = await readSeating(db, scope)
        if (latest?.base && isActive()) setSnapshot(latest)
        return latest?.base
      }}
      onSave={async (base, value) => {
        const result = await saveSeating(db, scope, base, value, isActive, id => receipts.current.get(id))
        if (result.kind === 'created') {
          appStore.notifyDataChanged()
          getSyncRuntime()?.wake()
        }
        return result
      }}
      onExport={(value, students, objects) => exportSeating(exportHost.current, snapshot.classroomName, value, students, objects)}
      onPrint={(value, students, objects) => printSeating(snapshot.classroomName, value, students, objects)} />
  </>
}
