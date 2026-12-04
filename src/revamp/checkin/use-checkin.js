import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { classWriteMessages } from '../data/class-write-policy.js'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { showDay, useViewedDay } from '../journal/viewed-day.js'
import { publishCheckinEvent } from './checkin-events.js'
import { checkinModel, checkinTaskAvailability, planCheckin, reconcileDraft, STATUSES } from './checkin-model.js'
import { discardDraft, discardEmptyDraftWithHistory, openDraft, readCheckin, submitCheckin, updateDraft } from './checkin-storage.js'

const READ_ERROR = '這份作業的點收資料暫時讀不到。'
const SAVE_ERROR = '草稿未能儲存在這台裝置。'
const DRAFT_CHANGED = '草稿已在別處變更。'
const SUBMIT_ERROR = '點收未能儲存在這台裝置。'
const NOT_CREATED = '這個班沒有建成，不能再記。請到設定清除，或等班級建好'

function changeText(name, change) {
  if (!change.before) return `${name} 的作業資料已更新`
  const { before, after, removedMark } = change
  if (removedMark && after && before.status !== after.status) {
    return `${name} 被別處改成${STATUSES[after.status][0]}，標記已取消`
  }
  if (removedMark) return `${name} 的作業資料已更新，標記已取消`
  return `${name} 的作業資料已更新`
}

export function useCheckin() {
  const { db, scope, dataVersion } = useAppState()
  const { date } = useViewedDay()
  const [read, setRead] = useState(null)
  const [readKey, refresh] = useState(0)
  const [entry, setEntry] = useState(null)
  const [notice, setNotice] = useState('')
  const [announcements, setAnnouncements] = useState([])
  const [busy, setBusy] = useState(false)
  const current = useRef(null)
  const announced = useRef(new Set())
  const transitioning = useRef(false)
  const heading = useRef(null)
  const section = useRef(null)
  const data = read?.db === db && read?.scope === scope ? read : null
  const active = entry?.db === db && entry?.scope === scope ? entry : null
  const taskId = active?.taskId
  const activeDate = active?.date
  const rows = active?.initialRead !== data ? data?.snapshot?.rows : null
  const activeModel = active?.model
  const model = useMemo(() => taskId && rows ? checkinModel(rows, taskId, activeDate) : activeModel,
    [taskId, rows, activeDate, activeModel])
  const unavailable = model?.availability === 'unavailable' || (data?.error && model?.availability !== 'voided')
  const writeReason = useClassWritePolicy(scope)?.reason
  const blocked = Boolean(writeReason) || data?.snapshot?.state.notCreated === true

  useEffect(() => {
    if (!db || !scope) return undefined
    let live = true
    readCheckin(db, scope).then(
      snapshot => { if (live) setRead({ db, scope, snapshot }) },
      () => { if (live) setRead({ db, scope, error: true }) },
    )
    return () => { live = false }
  }, [db, scope, dataVersion, readKey])

  useEffect(() => {
    const session = current.current
    if (session && (session.db !== db || session.scope !== scope)) {
      current.current = null
      setEntry(null)
      setNotice('')
      setAnnouncements([])
    }
    announced.current.clear()
  }, [db, scope])

  useEffect(() => {
    if (!active?.taskId) return
    const title = heading.current
    const panel = section.current
    const workPage = panel?.closest('.ppt-work-page')
    if (workPage && getComputedStyle(workPage).flexDirection === 'column') {
      title?.focus({ preventScroll: true })
      panel.scrollIntoView({ block: 'start' })
    } else {
      title?.focus()
    }
  }, [active?.taskId])

  function locate(studentId) {
    const target = [...(section.current?.querySelectorAll('[data-checkin-student]') ?? [])]
      .find(card => card.dataset.checkinStudent === studentId)?.querySelector('.ppt-checkin-card__mark')
    if (!target) return false
    target.focus()
    target.scrollIntoView({ block: 'nearest' })
    return true
  }

  function emit(session, kind, person, before, after, text, identity) {
    const id = JSON.stringify([session.scope.accountId, session.scope.classId, session.taskId, kind, person.id, identity])
    if (announced.current.has(id)) return
    announced.current.add(id)
    setAnnouncements(messages => [...messages, { id, text }])
    publishCheckinEvent({
      id, kind, scope: session.scope, taskId: session.taskId, studentId: person.id, name: person.name,
      before, after, text, locate: () => current.current?.scope === session.scope &&
        current.current?.taskId === session.taskId && locate(person.id),
    })
  }

  function display(session) {
    if (current.current === session) setEntry({ ...session })
  }

  function reconcile(session, freshModel) {
    const draft = reconcileDraft(session.draft, freshModel)
    if (draft === session.draft) return false
    for (const [id, change] of draft.changes) {
      if (session.draft.changes.get(id) === change) continue
      const name = change.after?.name ?? change.before?.name
      emit(session, 'changed', { id, name }, change.before, change.after, changeText(name, change),
        [change.before?.version, change.after?.version])
    }
    session.draft = draft
    return true
  }

  function save(session) {
    const snapshot = session.draft
    session.write = session.write.then(async () => {
      if (session.stale) throw session.stale
      session.saved = await updateDraft(session.db, session.scope, session.taskId, session.saved.generation, snapshot)
      session.failure = null
    }).catch(error => {
      session.failure = error
      if (error.code === 'CHECKIN_DRAFT_CHANGED' || error.code === 'CLASS_NOT_CREATED') session.stale = error
      if (classWriteMessages[error.code]) refresh(value => value + 1)
      if (current.current === session) {
        setNotice(error.code === 'CHECKIN_DRAFT_CHANGED' ? DRAFT_CHANGED :
          error.code === 'CLASS_NOT_CREATED' ? NOT_CREATED : classWriteMessages[error.code] ?? SAVE_ERROR)
        display(session)
      }
    })
    display(session)
  }

  async function flush(session) {
    await session.write
    if (session.failure && !session.stale) {
      save(session)
      await session.write
    }
    return !session.failure || Boolean(session.stale)
  }

  const reconcileReading = useEffectEvent(() => {
    const session = current.current
    if (!active || !model || !session?.saved.generation || blocked || busy || session.stale ||
        session.scope !== scope || session.date !== date) return
    if (reconcile(session, model)) {
      save(session)
    }
  })
  useEffect(() => { reconcileReading() }, [model, busy, blocked, date, scope])

  function close(session, focus = true, openerRemoved = false) {
    if (current.current !== session) return
    current.current = null
    setEntry(null)
    setNotice('')
    setAnnouncements([])
    refresh(value => value + 1)
    if (focus) {
      requestAnimationFrame(() => {
        if (current.current) return
        if (!openerRemoved && session.opener.isConnected) session.opener.focus()
        else document.querySelector('.ppt-today__publish')?.focus()
      })
    }
  }

  function matches(session) {
    const state = appStore.getState()
    return state.scope === session.scope && state.db === session.db && current.current === session
  }

  async function run(action) {
    if (transitioning.current) return
    transitioning.current = true
    setBusy(true)
    try {
      return await action()
    } finally {
      transitioning.current = false
      setBusy(false)
    }
  }

  async function leaveSession(session) {
    try {
      if (!blocked && session.saved.generation && !session.stale && matches(session)) {
        const deleted = await discardEmptyDraftWithHistory(session.db, session.scope, session.taskId, session.saved.generation)
        if (deleted) setRead(previous => {
          if (previous?.db !== session.db || previous.scope !== session.scope || !previous.snapshot) return previous
          const drafts = new Map(previous.snapshot.drafts)
          drafts.delete(session.taskId)
          return { ...previous, snapshot: { ...previous.snapshot, drafts } }
        })
      }
      close(session)
    } catch {
      setNotice(SAVE_ERROR)
    }
  }

  function leave() {
    return run(async () => {
      const session = current.current
      if (session && await flush(session)) await leaveSession(session)
    })
  }

  async function leaveForView() {
    if (transitioning.current) return false
    const session = current.current
    if (!session) return true
    let left = false
    await run(async () => {
      if (!await flush(session) || !matches(session)) return
      close(session, false)
      left = true
    })
    return left
  }

  useEffect(() => {
    const session = current.current
    if (!active || !session || session.date === date || busy) return
    void run(async () => {
      if (await flush(session)) close(session, false)
      else showDay(session.date)
    })
  })

  async function open(card, opener, isCurrent = () => true, options) {
    return run(async () => {
      if (!db || !scope) return
      const previous = current.current
      if (previous?.scope === scope && previous.taskId === card.taskId && previous.date === date) {
        heading.current?.focus()
        return
      }
      if (previous?.scope === scope && !await flush(previous)) return
      if (!isCurrent() || appStore.getState().scope !== scope || appStore.getState().db !== db) return
      const session = { db, scope, date, taskId: card.taskId, opener, write: Promise.resolve() }
      try {
        const result = await openDraft(db, scope, card.taskId, date, options)
        if (!isCurrent() || appStore.getState().scope !== scope || appStore.getState().db !== db) return
        if (!result) return 'read_result'
        if (result.writeCode) {
          setNotice(result.writeCode === 'CLASS_NOT_CREATED' ? NOT_CREATED : classWriteMessages[result.writeCode] ?? READ_ERROR)
          return
        }
        session.draft = result.draft
        session.saved = session.draft
        session.model = result.model
        session.initialRead = data
        session.title = result.model.title || card.title
        current.current = session
        setNotice('')
        setAnnouncements([])
        for (const [id, change] of session.draft.changes) {
          const name = change.after?.name ?? change.before?.name
          emit(session, 'changed', { id, name }, change.before, change.after, changeText(name, change),
            [change.before?.version, change.after?.version])
        }
        display(session)
        refresh(value => value + 1)
      } catch {
        setNotice(READ_ERROR)
      }
    })
  }

  function edit(transform) {
    const session = current.current
    if (!session || !model || unavailable || blocked || transitioning.current || session.stale ||
        model.availability !== 'open' || !session.saved.generation || !matches(session)) return
    reconcile(session, model)
    session.draft = transform(session.draft, session)
    setNotice('')
    save(session)
  }

  function mark(person) {
    edit(draft => {
      const marks = new Map(draft.marks)
      if (marks.delete(person.id)) return { ...draft, marks }
      if (person.status !== 'pending' || person.queued || draft.changes.has(person.id) || draft.excludedGroups.has(person.groupId)) return draft
      marks.set(person.id, draft.choice)
      return { ...draft, marks }
    })
  }

  function choose(choice) {
    edit(draft => ({ ...draft, choice }))
  }

  function discard() {
    return run(async () => {
      const session = current.current
      if (!session || !matches(session)) return
      await session.write
      try {
        await discardDraft(session.db, session.scope, session.taskId, session.saved.generation)
        close(session, true, model?.availability === 'voided')
      } catch (error) {
        setNotice(error.code === 'CHECKIN_DRAFT_CHANGED' ? DRAFT_CHANGED : SAVE_ERROR)
      }
    })
  }

  function discardFromMenu(card, opener) {
    opener.focus({ preventScroll: true })
    const session = current.current
    if (session?.taskId === card.taskId && matches(session)) return discard()
    const draft = data?.snapshot?.drafts.get(card.taskId)
    if (!db || !scope || !draft?.generation) return
    return run(async () => {
      try {
        await discardDraft(db, scope, card.taskId, draft.generation)
        refresh(value => value + 1)
      } catch (error) {
        setNotice(error.code === 'CHECKIN_DRAFT_CHANGED' ? DRAFT_CHANGED : SAVE_ERROR)
      }
    })
  }

  function complete() {
    return run(async () => {
      const session = current.current
      if (!session || !matches(session) || !await flush(session) || session.stale) return
      try {
        const snapshot = await readCheckin(session.db, session.scope, session)
        if (!matches(session)) return
        const { model: fresh, localVersions } = snapshot
        setRead({ db: session.db, scope: session.scope, snapshot })
        if (snapshot.state.notCreated || fresh.availability !== 'open') {
          return
        }
        if (snapshot.drafts.get(session.taskId)?.generation !== session.saved.generation) {
          session.stale = new Error(DRAFT_CHANGED)
          setNotice(DRAFT_CHANGED)
          display(session)
          return
        }
        if (reconcile(session, fresh)) {
          save(session)
          await session.write
          if (session.failure) return
        }
        const plan = planCheckin(fresh, session.draft, localVersions)
        if (!matches(session)) return
        if (!plan.items.length) {
          const reasons = [...new Set(plan.skipped.map(person => person.reason))]
          if (reasons.length) setNotice(`這輪沒送出：${reasons.join('、')}。`)
          else await leaveSession(session)
          return
        }
        const result = await submitCheckin(session.db, session.scope, fresh, session.saved.generation, plan)
        if (result.kind === 'created') {
          close(session)
          appStore.notifyDataChanged()
          getSyncRuntime()?.wake()
          publishCheckinEvent({ kind: 'completed', ...result.handoff })
        } else if (result.code === 'CHECKIN_DATA_CHANGED') {
          refresh(value => value + 1)
          setNotice('點收資料剛更新，請再按一次完成點收。')
        } else if (result.code === 'CHECKIN_DRAFT_CHANGED') {
          session.stale = new Error(DRAFT_CHANGED)
          setNotice(DRAFT_CHANGED)
          display(session)
        } else {
          if (result.code === 'CLASS_NOT_CREATED') refresh(value => value + 1)
          setNotice(result.code === 'CLASS_NOT_CREATED' ? NOT_CREATED : classWriteMessages[result.code] ?? SUBMIT_ERROR)
        }
      } catch {
        setNotice(READ_ERROR)
      }
    })
  }

  const visibleDraft = active && model ? reconcileDraft(active.draft, model) : null
  const voided = data?.snapshot?.rows.filter(row => row.entity === 'task' && !row.incomplete &&
    row.value.voided === true && row.value.due_on === date && data.snapshot.drafts.has(row.key.task_id)) ?? []
  return {
    active, model, draft: visibleDraft, blocked, writeReason, unavailable, busy,
    readError: Boolean(data?.error), notice, announcements,
    drafts: data?.snapshot?.drafts, voided, heading, section, open, leave, leaveForView, mark, choose, discard, discardFromMenu, complete,
    taskAvailability: taskId => data?.snapshot && checkinTaskAvailability(data.snapshot.rows, taskId),
    taskRow: taskId => data?.snapshot?.rows.find(row => row.entity === 'task' && row.key.task_id === taskId && !row.incomplete),
  }
}
