import { useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { appStore, PAGES } from '../app/app-store.js'
import { dialogStack } from '../app/dialog-stack.js'
import { useAppState, useDialogStack } from '../app/use-app.js'
import DialogLayer from '../ui/DialogLayer.jsx'
import StudentMode from './StudentMode.jsx'
import { openStudentExit } from './open-student-mode.js'
import { sameScope } from './student-mode-model.js'
import { invalidateStudentMode, readMode, STUDENT_STORAGE_ERROR } from './student-mode-session.js'

function StudentWorkspace({ mode }) {
  const dialogs = useDialogStack()
  return <>
    <div inert={dialogs.length > 0}>
      <StudentMode scope={mode} onExit={opener => openStudentExit(mode, opener)} />
    </div>
    <DialogLayer />
  </>
}

export default function StudentModeGate({ children }) {
  const { db, status } = useAppState()
  const [snapshot, setSnapshot] = useState(null)

  useLayoutEffect(() => {
    if (!db) return undefined
    let live = true
    let readNumber = 0
    let previous
    let readFailed = false
    let inCache = false
    let masked = false
    const root = document.getElementById('root')

    function show(next, updateWorkspace) {
      const update = () => {
        updateWorkspace?.()
        setSnapshot(next)
      }
      if (masked || updateWorkspace) flushSync(update)
      else update()
      if (masked) {
        root.hidden = false
        masked = false
      }
    }

    async function refresh(onlyIfChanged = false) {
      if (inCache) return
      const read = ++readNumber
      try {
        const next = await readMode(db)
        if (!live || read !== readNumber) return
        const { record, usable } = next
        const active = record?.status === 'active'
        const changed = record?.id !== previous?.record?.id || record?.status !== previous?.record?.status
        if (onlyIfChanged && previous && !changed && usable === previous.usable && !readFailed) return
        const invalid = active && !usable
        const resume = changed && previous && record?.status === 'exited'
        const lost = invalid || (changed && previous && record?.status === 'invalid' &&
          (!record.cleared || sameScope(record, appStore.getCurrentClass())))
        const adopt = active && usable && (changed || !previous?.usable)
        const align = active && usable &&
          (!sameScope(record, appStore.getCurrentClass()) || appStore.getCurrentPage() !== PAGES.work)
        const updateWorkspace = adopt || align || resume || lost ? () => {
          if (adopt || resume || lost) dialogStack.clear()
          if (lost || (resume && !usable)) appStore.setCurrentClass(null)
          else if (align || resume) appStore.setCurrentClass(record, PAGES.work)
        } : undefined
        previous = next
        readFailed = false
        show(next, updateWorkspace)
        if (invalid) void invalidateStudentMode(db, record).catch(() => {})
      } catch {
        if (live && read === readNumber) {
          readFailed = true
          show({ error: true }, () => dialogStack.clear())
        }
      }
    }

    function suspend() {
      inCache = true
      readNumber++
      dialogStack.clear()
      flushSync(() => setSnapshot(null))
    }

    function restore() {
      inCache = false
      root.hidden = true
      masked = true
      void refresh()
    }

    function onPageHide(event) {
      if (event.persisted) suspend()
    }

    function onPageShow(event) {
      if (event.persisted) restore()
      else void refresh()
    }

    function recheck() {
      if (!masked) void refresh(true)
    }

    function onVisible() {
      if (document.visibilityState === 'visible' && document.hidden === false) recheck()
    }

    const unsubscribe = appStore.subscribeDataChanged(refresh)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('popstate', recheck)
    document.addEventListener('visibilitychange', onVisible)
    void refresh()
    return () => {
      live = false
      if (masked) root.hidden = false
      unsubscribe()
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('popstate', recheck)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [db])

  if (status === 'error' || snapshot?.error) {
    return <div className="ppt-app" data-app-status="error">
      <div className="ppt-shell">
        <main className="ppt-pages">
          <p className="ppt-app-error" role="alert">{STUDENT_STORAGE_ERROR}</p>
        </main>
      </div>
    </div>
  }
  if (!snapshot) return null
  if (snapshot.usable && snapshot.record.status === 'active') {
    return <StudentWorkspace key={snapshot.record.id} mode={snapshot.record} />
  }
  return children
}
