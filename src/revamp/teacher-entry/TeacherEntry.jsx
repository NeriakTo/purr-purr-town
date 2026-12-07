import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { enterClass } from '../app/entry-page.js'
import { dialogStack } from '../app/dialog-stack.js'
import { useAppState } from '../app/use-app.js'
import { ClearLocalClassButton } from '../settings/ClearLocalClass.jsx'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { listConfirmedRowsByEntity } from '../data/confirmed-data.js'
import { listClassStatesInTransaction } from '../read/read-storage.js'
import { classNotCreated } from '../data/class-write-policy.js'
import { showBackupReminder } from '../read/backup-availability.js'
import { createReadSync } from '../read/read-sync.js'
import { withScopeLogin } from '../session/login-identity.js'
import { getLocalSessionState } from '../session/session.js'
import { CLASS_WRITE_STORES, getClassState, listUnavailableLocalClasses, readClassWritePolicyInTransaction, runStorageTransaction } from '../storage/queue-storage.js'
import ClassArchiveMenu from './ClassArchiveMenu.jsx'
import AuthForm from './AuthForm.jsx'
import CreateVillageForm from './CreateVillage.jsx'
import { openTeacherRelogin } from './open-relogin.js'
import { useOnline } from './use-online.js'
import './teacher-entry.css'

const LIST_ERROR = '無法取得村莊清單，請再試一次'
const archived = item => item.policy?.archived ?? item.value.status === 'archived'

function openCreateVillage(db, login, returnFocus, onCreated) {
  const request = { pending: false }
  const close = () => dialogStack.close(id)
  const id = dialogStack.open({
    title: '建立新村莊', key: 'create-village', size: 'S', returnFocus,
    initialFocus: '[name="school_year"]', onRequestClose: () => { if (!request.pending) close() },
    content: <CreateVillageForm db={db} login={login} close={close} request={request} onCreated={onCreated} />,
  })
}

function localCreationCard(state) {
  const { classCreation, classId } = state
  if (!classCreation || (classCreation.listed && (state.listedOnServer === false || state.accessDenied))) return null
  return {
    classId, value: state.classSummary ?? classCreation.payload,
    archiveDisabled: !classCreation.listed ? '班級建好之後才能封存' : '',
    needsConfirmation: !classCreation.listed && Boolean(classCreation.outcome),
    ...(!classCreation.listed && {
      count: classCreation.payload.student_count,
      notCreated: classNotCreated(state),
      pending: !classCreation.outcome,
      offlineCreation: classCreation.offline,
    }),
  }
}

function selectableClasses(db, accountId, localOnly, localClassId) {
  return runStorageTransaction(db, [...CLASS_WRITE_STORES, 'queuedTargets'], 'readonly', async tx => {
    const states = await listClassStatesInTransaction(tx, accountId)
    const cards = await Promise.all(states.map(async state => {
      const { classId, clearGeneration, classSummary } = state
      const policy = await readClassWritePolicyInTransaction(tx, state, state)
      const creation = localCreationCard(state)
      if (localClassId && classId !== localClassId && !creation) return null
      if (creation && !state.classCreation.listed) return { ...creation, clearGeneration, policy }
      if (state.accessDenied || state.listedOnServer === false) return null
      if (localOnly ? !policy.hasClassRow : state.listedOnServer !== true || !classSummary) return null
      return { classId, clearGeneration, value: classSummary ?? policy.classValue, policy,
        backupReminder: showBackupReminder(state),
        notCreated: classNotCreated(state), archiveDisabled: classNotCreated(state) ? '班級建好之後才能封存' : '' }
    }))
    return cards.filter(card => card?.value)
  })
}

async function loadClasses({ db, login, expired, online, localClassId, signal }) {
  const { accountId } = login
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
  const result = await createReadSync({ db, transport, now: clock.now }).readClasses(accountId, { signal, login })
  if (signal.aborted) return null
  if (result.kind === 'login_required') {
    await markRequiresLogin(result.token)
    return { kind: 'expired' }
  }
  if (result.kind === 'unreachable') {
    return { kind: 'offline', classes: await selectableClasses(db, accountId, true) }
  }
  if (result.kind !== 'success') return { kind: 'error' }
  appStore.notifyDataChanged()
  return { kind: 'success', classes: await selectableClasses(db, accountId, false) }
}

function ClassCard({ db, login, item, onEnter, focusHeading, refresh, archiveDestination }) {
  const { classId, value } = item
  const name = value.alias || value.name
  return <article className="ppt-entry-card" data-history-destination={archiveDestination || undefined}>
    <h3>{name}</h3>
    {(value.school_year || value.teacher_name) && <div className="ppt-entry-meta">
      {value.school_year && <span>{value.school_year}學年</span>}
      {value.teacher_name && <span>村長 {value.teacher_name}</span>}
    </div>}
    {archived(item) && <span className="ppt-entry-archived">已封存</span>}
    {item.backupReminder && <span>逾 7 天未備份</span>}
    {item.count != null && <span>{item.count} 位村民</span>}
    {item.pending && <div>
      <strong>尚未送出</strong>
      {item.offlineCreation && <p>在這台裝置離線建的，連線後自動送出</p>}
    </div>}
    {item.notCreated && <div>
      <strong>沒有建成</strong>
      <p>先停止新增，可以進去看與處理</p>
      <p>要清掉，請進班到設定清除</p>
    </div>}
    <button className="ppt-button ppt-entry-primary" type="button" onClick={() => onEnter(classId, name)}>進入村莊</button>
    <ClassArchiveMenu db={db} login={login} item={item} focusHeading={focusHeading} refresh={refresh}
      archiveDestination={archiveDestination} />
  </article>
}

function ClassPicker({ db, login, localClassId, focusPicker }) {
  const { accountId, token, loggedInAt, workspaceId, requiresLogin, expiresAt, firstRelayedAt } = login
  const online = useOnline()
  const { dataVersion } = useAppState()
  const [unavailable, setUnavailable] = useState([])
  const [createdHere, setCreatedHere] = useState(null)
  const [cachedClasses, setCachedClasses] = useState(null)
  const [archiveDestination, setArchiveDestination] = useState(null)
  const pickerHeading = useRef(null)
  const focusHeading = useCallback(() => pickerHeading.current?.focus({ preventScroll: true }), [])
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const classId = appStore.consumeClassArchiveFocus(login)
      if (classId) setArchiveDestination(classId)
    })
    return () => cancelAnimationFrame(frame)
  }, [login])
  useLayoutEffect(() => {
    if (!focusPicker) return undefined
    const frame = requestAnimationFrame(() => {
      if (!dialogStack.getStack().length && appStore.consumeClassClearFocus()) pickerHeading.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [focusPicker])
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(null)
  const [failedEntry, setFailedEntry] = useState(null)
  const latestEntry = useRef(null)
  useLayoutEffect(() => () => { latestEntry.current = null }, [accountId, loggedInAt, workspaceId])

  const request = useMemo(() => ({ db, online, localClassId, attempt,
    login: { accountId, token, loggedInAt, workspaceId, requiresLogin, expiresAt, firstRelayedAt },
  }), [db, accountId, token, loggedInAt, workspaceId, requiresLogin, expiresAt, firstRelayedAt, online, localClassId, attempt])
  const previous = loaded?.request
  const sameList = previous?.db === request.db && previous.online === request.online &&
    previous.localClassId === request.localClassId && previous.login.token === token &&
    previous.login.workspaceId === workspaceId && previous.login.loggedInAt === loggedInAt &&
    previous.login.requiresLogin === requiresLogin && previous.login.expiresAt === expiresAt &&
    previous.login.firstRelayedAt === firstRelayedAt
  const result = sameList ? loaded.result : null
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const apply = result => { if (!signal.aborted) setLoaded({ request, result }) }
    const expired = getLocalSessionState(request.login, Date.now()) === 'expired'
    loadClasses({ ...request, expired, signal }).then(apply, () => apply({ kind: 'error' }))
    return () => controller.abort()
  }, [request])

  useEffect(() => {
    let live = true
    listUnavailableLocalClasses(db, accountId).then(
      items => { if (live) setUnavailable(items) },
      () => { if (live) setUnavailable([]) },
    )
    return () => { live = false }
  }, [db, accountId, workspaceId, dataVersion, result])

  const classes = cachedClasses?.result === result ? cachedClasses.classes : result?.classes
  const needsConfirmation = classes?.some(item => item.needsConfirmation)
  const lastStatusReads = useRef(new Set())
  useEffect(() => {
    if (!online || localClassId) return
    const runtime = getSyncRuntime()
    if (!runtime) return
    for (const { classId, clearGeneration, policy, archiveDisabled } of classes ?? []) {
      if (archiveDisabled || (!policy?.conflict && policy?.rev)) continue
      const key = JSON.stringify([classId, clearGeneration, policy?.rev, policy?.conflict])
      if (lastStatusReads.current.has(key)) continue
      lastStatusReads.current.add(key)
      runtime.requestRead(withScopeLogin({ accountId, classId, clearGeneration, fullClassStatus: true }, request.login))
    }
  }, [accountId, classes, localClassId, online, request.login])
  useEffect(() => {
    if (!online || localClassId || !needsConfirmation) return undefined
    const timer = window.setInterval(() => {
      if (!document.hidden) setAttempt(value => value + 1)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [online, localClassId, needsConfirmation])

  useEffect(() => {
    const onReturn = () => {
      if (!document.hidden) setAttempt(value => value + 1)
    }
    document.addEventListener('visibilitychange', onReturn)
    return () => document.removeEventListener('visibilitychange', onReturn)
  }, [])

  useEffect(() => {
    if (!result?.classes) return undefined
    let live = true
    selectableClasses(db, accountId, Boolean(localClassId || result.kind === 'offline'), localClassId).then(classes => {
      if (live) setCachedClasses({ result, classes })
    }, () => {})
    return () => { live = false }
  }, [db, accountId, localClassId, result, dataVersion])

  const refreshStatus = useCallback(scope => {
    getSyncRuntime()?.requestRead(scope)
    if (online && !localClassId) setAttempt(value => value + 1)
  }, [online, localClassId])

  async function openClass(classId, classroomName) {
    const entry = {}
    latestEntry.current = entry
    setFailedEntry(null)
    try {
      const scope = { accountId, classId }
      const state = await getClassState(db, scope)
      const { listedOnServer, accessDenied, notCreated, clearGeneration } = state
      const local = localClassId || result?.kind === 'offline'
      const creation = localCreationCard(state)
      const [classRow] = local && !creation ? await listConfirmedRowsByEntity(db, scope, 'class') : []
      if (latestEntry.current !== entry) return
      if (!creation && (listedOnServer === false || accessDenied || (state.clearedLocally && !listedOnServer) ||
          (local && (notCreated || !classRow)))) {
        setAttempt(value => value + 1)
        return
      }
      await enterClass(withScopeLogin({ ...scope, classroomName, clearGeneration }, login))
    } catch {
      if (latestEntry.current === entry) setFailedEntry(request)
    }
  }

  const items = (classes ?? []).filter(item => !unavailable.some(record => record.classId === item.classId))
    .toSorted((a, b) => Number(archived(a)) - Number(archived(b)) ||
      Number(b.classId === createdHere) - Number(a.classId === createdHere))
  const retry = () => setAttempt(value => value + 1)
  return <section className="ppt-entry-picker">
    <h2 ref={pickerHeading} tabIndex={-1}>選擇村莊</h2>
    {items.length > 0 && <p>你的班級，已封存的在最後</p>}
    {!result && <p role="status">載入中</p>}
    {result?.kind === 'expired' && <button type="button" className="ppt-button"
      onClick={event => openTeacherRelogin(event.currentTarget)}>重新登入</button>}
    {result?.kind === 'success' && !items.length && <p>還沒有村莊</p>}
    {result?.kind === 'offline' && <div className="ppt-entry-offline" role="status">
      <strong>離線</strong>
      <span>{items.length ? '這台裝置存過的班' : '這台裝置沒有存過的班'}</span>
      {online && <button type="button" className="ppt-button" onClick={retry}>重試</button>}
    </div>}
    {(result?.kind === 'error' || failedEntry === request) && <div className="ppt-entry-message" role="alert">
      <p>{LIST_ERROR}</p>
      <button type="button" className="ppt-button" onClick={retry}>重試</button>
    </div>}
    <div><button type="button" className="ppt-button ppt-entry-primary"
      onClick={event => openCreateVillage(db, login, event.currentTarget, setCreatedHere)}>＋ 建立新村莊</button></div>
    {(items.length > 0 || unavailable.length > 0) && <div className="ppt-entry-cards">
      {items.map(item => <ClassCard key={item.classId} db={db} login={login} item={item} onEnter={openClass}
        focusHeading={focusHeading} refresh={refreshStatus} archiveDestination={item.classId === archiveDestination} />)}
      {unavailable.map(({ classId, name, clearGeneration }) => <article className="ppt-entry-card" key={classId}>
        <h3>{name}</h3>
        <ClearLocalClassButton db={db} scope={{ accountId, classId, clearGeneration }} name={name} />
      </article>)}
    </div>}
  </section>
}

export default function TeacherEntry({ db, login, localClassId, focusLogin, focusPicker }) {
  return <div className="ppt-entry">
    <header className="ppt-entry-heading">
      <h1>呼嚕嚕小鎮</h1>
      {login && <p>已登入：{login.teacherName}</p>}
    </header>
    {login ? <ClassPicker key={login.workspaceId ?? login.accountId} db={db} login={login} localClassId={localClassId} focusPicker={focusPicker} />
      : <section className="ppt-entry-login"><h2>登入</h2><AuthForm focusName={focusLogin} /></section>}
  </div>
}
