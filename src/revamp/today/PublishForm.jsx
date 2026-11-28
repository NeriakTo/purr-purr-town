import { useId, useLayoutEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { useAppState } from '../app/use-app.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { publishScopeKey, setPublishResult } from './publish-result.js'
import { publishTask, validPublishDate } from './publish-task.js'
import { nextDay, taskName } from './today-model.js'

// 發布新任務的表單：在「發布新任務」正下方就地展開，只在第二欄。欄位依序是任務名稱、任務類型、頁碼、截止日、指派對象，
// 每一欄標籤在上、輸入框整欄寬；底部靠右「取消」「發布」。
// 預設值由使用的畫面給（defaults 是 buildTodayTasks 的 form）：任務類型預設第一項、截止日是隔天、指派對象是全班。
// 任務類型與截止日沒動過時跟著預設值走；收起後再展開（元件重新掛上）全部回到預設值。
const NAME_HINT = '寫座號，不寫姓名或綽號'
const FAILURE = {
  not_created: '這個班沒有建成，不能再記',
  duplicate: '這份任務已有發布紀錄',
  changed: '班級資料已更新',
  save_failed: '存不進這台裝置',
}

function Field({ label, hint, hintId, children }) {
  return (
    <div className="ppt-today-form__field">
      <label className="ppt-today-form__control">
        <span className="ppt-today-form__label">{label}</span>
        {children}
      </label>
      {hint && <span className="ppt-today-form__hint" id={hintId}>{hint}</span>}
    </div>
  )
}

export default function PublishForm(props) {
  const { db, scope, login } = useAppState()
  return <ClassPublishForm key={publishScopeKey(scope)} {...props} db={db} scope={scope} accountId={login?.accountId} />
}

function ClassPublishForm({ id, defaults, onCancel, db, scope, accountId }) {
  const [title, setTitle] = useState('')
  const [page, setPage] = useState('')
  const [typeChoice, setTypeChoice] = useState(null)
  const [dueChoice, setDueChoice] = useState(null)
  const [knownTaskIds] = useState(() => new Set(defaults.knownTaskIds))
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const titleHint = useId()
  const pageHint = useId()
  const dueHint = useId()
  const type = defaults.taskTypes.includes(typeChoice) ? typeChoice : defaults.taskType
  const dueOn = dueChoice ?? defaults.dueOn
  const canPublish = db && scope && scope.accountId === accountId && defaults.assigneeCount > 0 &&
    title.trim() !== '' && validPublishDate(dueOn) && failure !== 'not_created'

  async function submit(event) {
    event.preventDefault()
    if (!canPublish || writing.current) return

    const isCurrent = () => {
      const current = appStore.getState()
      return current.db === db && current.scope === scope && current.login?.accountId === accountId
    }
    if (!isCurrent()) return
    const publishedOn = machineDate(formatDeviceDate(new Date()))
    const input = {
      title: title.trim(),
      task_type: type,
      page_text: page.trim() || null,
      published_on: publishedOn,
      due_on: dueChoice ?? nextDay(publishedOn),
    }
    writing.current = true
    setBusy(true)
    setFailure(null)
    const result = await publishTask({ db, scope, input, knownTaskIds, isCurrent: () => mounted.current && isCurrent() })
    if (result.kind === 'created') {
      const { op_id: opId, payload } = result.operation
      setPublishResult(db, scope, { opId, taskId: payload.task_id, name: taskName(payload), dueOn: payload.due_on, status: 'pending' })
      if (mounted.current && isCurrent()) onCancel()
    } else if (mounted.current && isCurrent()) {
      setFailure(result.kind)
    }
    writing.current = false
    if (mounted.current) setBusy(false)
  }

  return (
    <form id={id} className="ppt-today-form" onSubmit={submit}>
      <Field label="任務名稱" hint={NAME_HINT} hintId={titleHint}>
        <input className="ppt-today-form__input" type="text" value={title} aria-describedby={titleHint} onChange={event => setTitle(event.target.value)} />
      </Field>
      <Field label="任務類型">
        <select className="ppt-today-form__input" value={type} onChange={event => setTypeChoice(event.target.value)}>
          {defaults.taskTypes.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </Field>
      <Field label="頁碼" hint={NAME_HINT} hintId={pageHint}>
        <input className="ppt-today-form__input" type="text" value={page} aria-describedby={pageHint} onChange={event => setPage(event.target.value)} />
      </Field>
      <Field label="截止日" hint="今日發布，可調整截止日期" hintId={dueHint}>
        <input className="ppt-today-form__input" type="date" value={dueOn} aria-describedby={dueHint} onChange={event => setDueChoice(event.target.value)} />
      </Field>
      <div className="ppt-today-form__field">
        <span className="ppt-today-form__label">指派對象</span>
        <span className="ppt-today-form__value">{`全班 ${defaults.assigneeCount} 人`}</span>
      </div>
      {failure && <div role="alert">{FAILURE[failure]}</div>}
      <div className="ppt-today-form__actions">
        <button type="button" className="ppt-today-btn" onClick={onCancel} disabled={busy}>取消</button>
        <button type="submit" className="ppt-today-btn ppt-today-btn--primary" disabled={!canPublish || busy}>發布</button>
      </div>
    </form>
  )
}
