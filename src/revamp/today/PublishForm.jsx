import { useLayoutEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { useAppState } from '../app/use-app.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import DateField from '../ui/DateField.jsx'
import { publishScopeKey, setPublishResult } from './publish-result.js'
import { publishTask, validPublishDate } from './publish-task.js'
import { exemptStudentsOf, nextDay, taskName } from './today-model.js'
import { PublishExemptions, PublishSubjects } from './PublishSubjects.jsx'
import Field from './TaskField.jsx'

// 發布新任務的表單：在「發布新任務」正下方就地展開，只在第二欄。欄位依序是任務名稱、任務類型、頁碼、截止日、科目，
// 每一欄標籤在上、輸入框整欄寬；底部靠右「取消」「發布」。
// 預設值由使用的畫面給（defaults 是 buildTodayTasks 的 form）：任務類型預設第一項、截止日是隔天、科目不選。
// 任務類型與截止日沒動過時跟著預設值走；收起後再展開（元件重新掛上）全部回到預設值。
const FAILURE = {
  not_created: '這個班沒有建成，不能再記',
  duplicate: '這份任務已有發布紀錄',
  changed: '班級資料已更新',
  save_failed: '存不進這台裝置',
}

export default function PublishForm(props) {
  const { db, scope, login } = useAppState()
  return <ClassPublishForm key={publishScopeKey(scope)} {...props} db={db} scope={scope} accountId={login?.accountId} />
}

function ClassPublishForm({ id, defaults, writeReason, onCancel, db, scope, accountId }) {
  const [title, setTitle] = useState('')
  const [page, setPage] = useState('')
  const [typeChoice, setTypeChoice] = useState(null)
  const [dueChoice, setDueChoice] = useState(null)
  const [subjectChoice, setSubjectChoice] = useState(null)
  const [knownTaskIds] = useState(() => new Set(defaults.knownTaskIds))
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const type = defaults.taskTypes.includes(typeChoice) ? typeChoice : defaults.taskType
  const subject = defaults.subjects.includes(subjectChoice) ? subjectChoice : null
  const dueOn = dueChoice ?? defaults.dueOn
  const canPublish = !writeReason && db && scope && scope.accountId === accountId &&
    defaults.assigneeCount > 0 &&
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
      ...(subject ? { subject } : {}),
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
      <Field label="任務名稱">
        <input className="ppt-today-form__input" type="text" disabled={Boolean(writeReason)} value={title} onChange={event => setTitle(event.target.value)} />
      </Field>
      <Field label="任務類型">
        <select disabled={Boolean(writeReason)} className="ppt-today-form__input" value={type} onChange={event => setTypeChoice(event.target.value)}>
          {defaults.taskTypes.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </Field>
      <Field label="頁碼">
        <input className="ppt-today-form__input" type="text" disabled={Boolean(writeReason)} value={page} onChange={event => setPage(event.target.value)} />
      </Field>
      <Field label="截止日">
        <DateField className="ppt-today-form__input" disabled={Boolean(writeReason)} value={dueOn} onChange={setDueChoice} />
      </Field>
      <PublishSubjects subjects={defaults.subjects} subject={subject} onChange={setSubjectChoice} disabled={busy || Boolean(writeReason)} />
      <PublishExemptions students={exemptStudentsOf(defaults.exemptionRoster, subject)} />
      {(writeReason || failure) && <div role="alert">{writeReason || FAILURE[failure] || failure}</div>}
      <div className="ppt-today-form__actions">
        <button type="button" className="ppt-today-btn" onClick={onCancel} disabled={busy}>取消</button>
        <button type="submit" className="ppt-today-btn ppt-today-btn--primary" disabled={!canPublish || busy}>發布</button>
      </div>
    </form>
  )
}
