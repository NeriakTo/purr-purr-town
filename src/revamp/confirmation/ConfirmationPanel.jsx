import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack } from '../app/dialog-stack.js'
import { STATUSES } from '../checkin/checkin-model.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openNestedDialog } from '../nested/nested-dialog.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { acknowledgeConfirmation, refreshConfirmation, saveConfirmation, useConfirmation } from './confirmation-data.js'
import { confirmationError } from './confirmation-model.js'
import './confirmation.css'

const dateLabel = date => date.split('-').slice(1).map(Number).join('/')
const label = value => STATUSES[value]?.[0]
const proposalLabel = value => value === 'pending' ? '收回' : '學生記' + label(value)
const marks = ['pending', 'on_time', 'late', 'missing', 'leave', 'exempt', 'makeup']
const staleText = '繳交狀態已變更，請重新查看'
const saveError = '存不進這台裝置，請再試一次'
const tooMany = '這一組筆數超過一次可確認的上限，請先逐筆處理'

function sortDue(left, right, today) {
  return Number(right === today) - Number(left === today) || right.localeCompare(left)
}

function teamsOf(entries, today, source) {
  const byTeam = new Map()
  for (const entry of entries) {
    if (!byTeam.has(entry.teamId)) byTeam.set(entry.teamId, { id: entry.teamId, name: entry.team, entries: [] })
    byTeam.get(entry.teamId).entries.push(entry)
  }
  for (const team of byTeam.values()) team.entries.sort((left, right) =>
    Number(right.id === source?.id) - Number(left.id === source?.id) ||
    sortDue(left.due, right.due, today) || left.seat - right.seat ||
    left.task_id.localeCompare(right.task_id) || left.id.localeCompare(right.id))
  return [...byTeam.values()].sort((left, right) => {
    const located = team => team.entries.some(entry => entry.id === source?.id)
    return Number(located(right)) - Number(located(left)) ||
      Number(left.id === null) - Number(right.id === null) || left.name.localeCompare(right.name, 'zh-TW')
  })
}

function summaryOf(model, batch) {
  const total = { done: 0, pending: 0, rejected: 0 }
  for (const { entry, opId } of batch) {
    if (model.queuedIds.has(opId)) total.pending++
    else if (model.attention.some(record => record.op_id === opId)) total.rejected++
    else if (model.confirmations.get(entry.id)?.value.processed_op_id === opId &&
        model.confirmations.get(entry.id)?.value.status === 'confirmed') total.done++
  }
  return [total.done && `已確認 ${total.done} 筆`, total.pending && `待送 ${total.pending} 筆`,
    total.rejected && `沒送成 ${total.rejected} 筆`].filter(Boolean).join('、')
}

function rowResult(resolution) {
  if (resolution.status === 'confirmed') return '已確認：' + proposalLabel(resolution.proposed)
  return resolution.status === 'rejected' ? '已駁回' : '已改記為' + label(resolution.mark)
}

function Action({ children, primary, ...props }) {
  return <button type="button" className={primary ? 'ppt-button ppt-confirmation__primary' : 'ppt-button'} {...props}>{children}</button>
}

function ChangeMark({ entry, close, submit }) {
  const [mark, setMark] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  async function save() {
    if (!mark || saving.current) return
    saving.current = true
    setBusy(true)
    try {
      await submit({ kind: 'mark', entries: [entry], mark })
    } finally {
      close()
    }
  }
  return <>
    <p>{entry.seat} <span>{entry.name}</span> · {entry.title}</p>
    <p>{proposalLabel(entry.proposed)}</p>
    <fieldset className="ppt-confirmation__marks">
      <legend>改狀態</legend>
      {marks.filter(value => value !== entry.mark && !(value === 'pending' && entry.mark === 'unknown')).map(value =>
        <label key={value}><input type="radio" name="confirmation-mark" checked={mark === value} disabled={busy}
          onChange={() => setMark(value)} /> {label(value)}</label>)}
    </fieldset>
    <NestedActions>
      <NestedButton disabled={busy} onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={!mark || busy} onClick={save}>確認</NestedButton>
    </NestedActions>
  </>
}

function Proposal({ entry, today, model, source, resolution, onBack, onEdit, onSave, busy }) {
  const { id, pending, due, seat, name, title, proposed } = entry
  const located = id === source?.id
  const earlier = due < today
  const issue = !pending && model.attention.findLast(record =>
    record.operation.payload?.confirmation_id === id || record.op_id === entry.attemptedOpId)
  const current = issue?.current?.value?.status
  return <li className="ppt-confirmation__row" data-confirmation-id={id}
    data-located={located || undefined} data-earlier={earlier || undefined}>
    <span className="ppt-confirmation__name"><b>{seat}</b> {name}</span>
    <span>{title} <small>截止 {dateLabel(due)}</small>
      {earlier && <small className="ppt-confirmation__earlier"><span aria-hidden="true">↶</span> 先前作業</small>}
    </span>
    <span className="ppt-confirmation__state">
      {resolution ? rowResult(resolution) : <>
        <LineIcon name={STATUSES[proposed][1]} />{proposalLabel(proposed)}
        {pending && <small>待送</small>}
      </>}
    </span>
    {resolution ? <Action primary disabled={busy} onClick={onBack}
      title="結案需要處理那一則，回到連線與待送">知道了並返回</Action>
      : (entry.proposalRev !== null && !entry.finished) && <div className="ppt-confirmation__actions">
        <Action disabled={pending || busy} onClick={() => onSave({ kind: 'confirm', entries: [entry] })}>確認</Action>
        <Action title="不接受這筆提議" disabled={pending || busy}
          onClick={() => onSave({ kind: 'reject', entries: [entry] })}>駁回</Action>
        <Action title="改記別的狀態" disabled={pending || busy}
          onClick={event => onEdit(entry, event.currentTarget)}>改記別的</Action>
      </div>}
    {issue && <p className="ppt-confirmation__reason">{confirmationError(issue.code)}{current && label(current) && <> · {label(current)}</>}</p>}
  </li>
}

function Team({ team, today, model, source, resolution, busy, onSave, onEdit, onBack }) {
  const heading = useId()
  const entries = team.entries.filter(entry => !entry.pending && !entry.finished)
  const dates = new Map()
  for (const { due } of entries) dates.set(due, (dates.get(due) ?? 0) + 1)
  const days = [...dates].sort(([left], [right]) => sortDue(left, right, today))
  return <section className="ppt-confirmation__team" aria-labelledby={heading}>
    <header>
      <h3 id={heading}>{team.name}</h3>
      <span className="ppt-confirmation__scope" title="確認整組會確認的範圍">
        {days.map(([due, count]) => <span key={due}>{dateLabel(due)} {count} 筆{due < today && ' 先前作業'}</span>)}
      </span>
      {team.entries.some(entry => entry.proposalRev !== null && !entry.finished) &&
        <Action primary title="確認這一組列出的每一筆" disabled={!entries.length || busy}
          onClick={() => onSave({ kind: 'confirm', teamId: team.id, entries })}>確認整組</Action>}
    </header>
    <ul>{team.entries.map(entry => <Proposal key={entry.id} {...{
      entry, today, model, source, busy, onSave, onEdit, onBack,
      resolution: entry.id === source?.id ? resolution : null,
    }} />)}</ul>
  </section>
}

function isOpen(db, scope, id) {
  const state = appStore.getState()
  return state.db === db && state.scope === scope && state.login?.accountId === scope.accountId &&
    dialogStack.getStack().some(entry => entry.id === id())
}

export default function ConfirmationPanel({ db, scope, source, dialogId }) {
  const snapshot = useConfirmation(scope, true, source)
  const model = snapshot?.model
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [batch, setBatch] = useState([])
  const [attempts, setAttempts] = useState([])
  const [day, setDay] = useState(() => machineDate(formatDeviceDate(new Date())))
  const saving = useRef(false)
  const tabId = useId()
  const listId = useId()
  const root = useRef(null)
  const lastFocus = useRef(null)
  const positioned = useRef(false)
  const needsRead = model?.needsRead === true
  const resolution = model?.resolution

  useEffect(() => {
    const timer = setInterval(() => setDay(machineDate(formatDeviceDate(new Date()))), 60_000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (needsRead) refreshConfirmation(scope, true)
  }, [needsRead, scope])

  useLayoutEffect(() => {
    const target = root.current?.querySelector('[data-located="true"]')
    if (target && !positioned.current) {
      target.scrollIntoView({ block: 'nearest' })
      positioned.current = true
    }
    if (lastFocus.current && !lastFocus.current.isConnected && document.activeElement === document.body &&
        dialogStack.getStack().at(-1)?.id === dialogId()) {
      root.current?.querySelector('[role="tab"]')?.focus()
      lastFocus.current = null
    }
  })

  const active = () => isOpen(db, scope, dialogId)

  async function submit(action) {
    if (saving.current || !active()) return
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await saveConfirmation(db, scope, action, active)
      if (!active()) return
      if (result.kind === 'created') {
        const created = action.entries.map((entry, index) => ({ entry, opId: result.operations[index].op_id }))
        setAttempts(previous => [...previous.filter(item => !created.some(next => next.entry.id === item.entry.id)), ...created])
        if (Object.hasOwn(action, 'teamId')) setBatch(created)
        refreshConfirmation(scope)
      } else {
        setError(result.kind === 'stale' ? staleText : result.kind === 'limit' ? tooMany : saveError)
        if (result.kind === 'stale') refreshConfirmation(scope, true)
      }
    } catch {
      if (active()) setError(saveError)
    } finally {
      saving.current = false
      if (active()) setBusy(false)
    }
  }

  async function back() {
    if (!resolution || saving.current || !active()) return
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await acknowledgeConfirmation(db, scope, source, source.members, resolution, active)
      if (!active()) return
      refreshConfirmation(scope)
      if (result.kind === 'acknowledged') dialogStack.close(dialogId())
      else setError('這筆提議已經處理，請查看目前的紀錄')
    } finally {
      saving.current = false
      if (active()) setBusy(false)
    }
  }

  function edit(entry, opener) {
    openNestedDialog({ title: '改記別的狀態', returnFocus: opener,
      content: ({ close }) => <ChangeMark entry={entry} close={close} submit={submit} /> })
  }

  const remembered = new Map(attempts.map(({ entry, opId }) => [entry.id, { ...entry, attemptedOpId: opId }]))
  const visible = (model?.entries ?? []).map(entry => ({ ...entry, attemptedOpId: remembered.get(entry.id)?.attemptedOpId }))
  for (const entry of remembered.values()) {
    if (!visible.some(current => current.id === entry.id) &&
        model?.attention.some(record => record.op_id === entry.attemptedOpId)) visible.push({ ...entry, finished: true })
  }
  if (source?.entry && resolution && !visible.some(entry => entry.id === source.id)) {
    visible.push({ ...source.entry, finished: true })
  }
  const summary = model && summaryOf(model, batch)

  return <div className="ppt-confirmation" ref={root} onFocus={event => { lastFocus.current = event.target }}>
    <div role="tablist" aria-label="待確認">
      <button type="button" className="ppt-button ppt-confirmation__tab" role="tab" aria-selected="true"
        aria-controls={listId} id={tabId}>學生點收 {model?.count ?? 0}</button>
    </div>
    <div className="ppt-confirmation__list" role="tabpanel" aria-labelledby={tabId} id={listId} tabIndex={0}>
      <p>學生點的提議，你確認了才算</p>
      {source?.members && <div className="ppt-confirmation__source">
        <div>從連線與待送的「需要處理」過來</div>
        <div>{resolution ? `${source.entry.name} 的提議處理好了，按「知道了並返回」結案那一則`
          : `${source.entry.name} 的自動準時沒有成立，先處理他的提議`}</div>
      </div>}
      {error && <p role="alert">{error}</p>}
      {summary && <p role="status">{summary}</p>}
      {!snapshot && <p role="status">載入中</p>}
      {(snapshot?.error || needsRead) && <div>
        <p role="status">讀不到待確認資料，請再試一次</p>
        <Action onClick={() => refreshConfirmation(scope, true)}>再試一次</Action>
      </div>}
      {model && !visible.length && !needsRead && <p>目前沒有待確認的學生提議</p>}
      {teamsOf(visible, day, source).map(team =>
        <Team key={team.id ?? ''} {...{ team, today: day, model, source, resolution, busy, onSave: submit, onEdit: edit, onBack: back }} />)}
    </div>
  </div>
}
