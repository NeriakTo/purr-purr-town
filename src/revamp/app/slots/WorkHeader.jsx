import { useClassWritePolicy } from '../use-class-write-policy.js'
import { useEffect, useState } from 'react'
import { getClassState } from '../../storage/queue-storage.js'
import { studentClassAvailable } from '../../student-mode/student-mode-session.js'
import WorkTopBar from '../../work/WorkTopBar.jsx'
import { useAppState } from '../use-app.js'

// 工作畫面的頁首內容：畫在 <header className="ppt-header"> 裡面，是第 4 版深色切面的頁首（work/WorkTopBar.jsx）。
// 班名、同步摘要與開「連線與待送」的函式由 App.jsx 傳入（橫幅與頁首指示共用同一份同步摘要），
// 頁首另外要用的資料（達成率）由頁首元件自己讀。
export default function WorkHeader({ classroomName, summary, onOpenConnection }) {
  const reason = useClassWritePolicy()?.reason
  const { db, scope, dataVersion } = useAppState()
  const [studentEntry, setStudentEntry] = useState(null)
  useEffect(() => {
    if (!db || !scope) return undefined
    let current = true
    getClassState(db, scope).then(
      state => { if (current) setStudentEntry({ scope, available: studentClassAvailable(state) }) },
      () => { if (current) setStudentEntry(null) },
    )
    return () => { current = false }
  }, [db, scope, dataVersion])

  return <WorkTopBar classroomName={classroomName} summary={summary} onOpenConnection={onOpenConnection}
    studentEntryAvailable={!reason && studentEntry?.scope === scope && studentEntry?.available} />
}
