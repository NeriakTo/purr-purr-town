import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { enterClass } from '../app/entry-page.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { listConfirmedRowsByEntity } from '../data/confirmed-data.js'
import { listLocalClasses } from '../read/read-queries.js'
import { createReadSync } from '../read/read-sync.js'
import { getLocalSessionState } from '../session/session.js'
import { getClassState } from '../storage/queue-storage.js'
import AuthForm, { useOnline } from './AuthForm.jsx'
import { openTeacherRelogin } from './Relogin.jsx'
import './teacher-entry.css'

const LIST_ERROR = '無法取得村莊清單，請再試一次'
const archived = item => item.value.status === 'archived'

async function selectableClasses(db, accountId, localOnly, localClassId) {
  const states = await listLocalClasses(db, accountId)
  const candidates = states.filter(item => item.listedOnServer !== false && !item.notCreated
    && (!localClassId || item.classId === localClassId))
  if (!localOnly) return candidates.filter(item => item.listedOnServer === true && item.classSummary)
    .map(({ classId, classSummary: value }) => ({ classId, value }))

  const cached = await Promise.all(candidates.map(async item => {
    const scope = { accountId, classId: item.classId }
    const [classRow] = await listConfirmedRowsByEntity(db, scope, 'class')
    return classRow && { classId: item.classId, value: item.classSummary ?? classRow.value }
  }))
  return cached.filter(Boolean)
}

async function loadClasses({ db, accountId, expired, online, localClassId, signal }) {
  if (localClassId || !online) {
    return {
      kind: localClassId ? 'success' : 'offline',
      classes: await selectableClasses(db, accountId, true, localClassId),
    }
  }
  if (expired) return { kind: 'expired' }
  const context = getSyncRuntime()?.getRequestContext()
  if (!context) return { kind: 'error' }

  const { transport, clock, markRequiresLogin } = context
  const result = await createReadSync({ db, transport, now: clock.now }).readClasses(accountId, { signal })
  if (signal.aborted) return null
  if (result.kind === 'login_required') {
    await markRequiresLogin(result.token)
    return { kind: 'expired' }
  }
  if (result.kind === 'unreachable') {
    return { kind: 'offline', classes: await selectableClasses(db, accountId, true) }
  }
  if (result.kind !== 'success') return { kind: 'error' }
  return { kind: 'success', classes: await selectableClasses(db, accountId, false) }
}

function ClassCard({ item, onEnter }) {
  const { classId, value } = item
  const name = value.alias || value.name
  return <article className="ppt-entry-card">
    <h3>{name}</h3>
    {(value.school_year || value.teacher_name) && <div className="ppt-entry-meta">
      {value.school_year && <span>{value.school_year}學年</span>}
      {value.teacher_name && <span>村長 {value.teacher_name}</span>}
    </div>}
    {archived(item) && <span className="ppt-entry-archived">已封存</span>}
    <button className="ppt-button ppt-entry-primary" type="button" onClick={() => onEnter(classId, name)}>進入村莊</button>
  </article>
}

function ClassPicker({ db, login, localClassId }) {
  const { accountId, token, loggedInAt } = login
  const expired = getLocalSessionState(login, Date.now()) === 'expired'
  const online = useOnline()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState(null)
  const [enterError, setEnterError] = useState(false)
  const latestEntry = useRef(null)
  useLayoutEffect(() => () => { latestEntry.current = null }, [accountId, token, loggedInAt])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setResult(null)
    setEnterError(false)
    const apply = next => { if (!signal.aborted) setResult(next) }
    loadClasses({ db, accountId, expired, online, localClassId, signal }).then(apply, () => apply({ kind: 'error' }))
    return () => controller.abort()
  }, [db, accountId, token, loggedInAt, expired, online, localClassId, attempt])

  async function openClass(classId, classroomName) {
    const entry = {}
    latestEntry.current = entry
    setEnterError(false)
    try {
      const scope = { accountId, classId }
      const { listedOnServer, notCreated } = await getClassState(db, scope)
      if (latestEntry.current !== entry) return
      if (listedOnServer === false || notCreated) {
        setAttempt(value => value + 1)
        return
      }
      await enterClass({ ...scope, classroomName })
    } catch {
      if (latestEntry.current === entry) setEnterError(true)
    }
  }

  const items = result?.classes?.toSorted((a, b) => Number(archived(a)) - Number(archived(b)))
  const retry = () => setAttempt(value => value + 1)
  return <section className="ppt-entry-picker">
    <h2>選擇村莊</h2>
    {!result && <p role="status">載入中</p>}
    {result?.kind === 'expired' && <button type="button" className="ppt-button"
      onClick={event => openTeacherRelogin(event.currentTarget)}>重新登入</button>}
    {result?.kind === 'success' && !items.length && <p>還沒有村莊</p>}
    {result?.kind === 'offline' && <div className="ppt-entry-offline" role="status">
      <strong>離線</strong>
      <span>{items.length ? '這台裝置存過的班' : '這台裝置沒有存過的班，請連線後再試'}</span>
      {online && <button type="button" className="ppt-button" onClick={retry}>重試</button>}
    </div>}
    {(result?.kind === 'error' || enterError) && <div className="ppt-entry-message" role="alert">
      <p>{LIST_ERROR}</p>
      <button type="button" className="ppt-button" onClick={retry}>重試</button>
    </div>}
    {items?.length > 0 && <div className="ppt-entry-cards">
      {items.map(item => <ClassCard key={item.classId} item={item} onEnter={openClass} />)}
    </div>}
  </section>
}

export default function TeacherEntry({ db, login, localClassId }) {
  return <div className="ppt-entry">
    <header className="ppt-entry-heading">
      <h1>呼嚕嚕小鎮</h1>
      {login && <p>已登入：{login.teacherName}</p>}
    </header>
    {login ? <ClassPicker key={login.accountId} db={db} login={login} localClassId={localClassId} />
      : <section className="ppt-entry-login"><h2>登入</h2><AuthForm /></section>}
  </div>
}
