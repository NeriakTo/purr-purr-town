import { useId, useState } from 'react'
import { STATUSES } from '../checkin/checkin-model.js'
import LineIcon from '../plaza/LineIcon.jsx'
import PassportCorrection from './PassportCorrection.jsx'
import { digits } from './passbook-model.js'
import { monthDay, STATUS } from './passport-model.js'

const HISTORY = ['makeup', 'missing', 'leave', 'exempt', 'on_time', 'pending']
const STATES = Object.keys(STATUS)

function TaskRows({ tasks, history, disabled, onStatus }) {
  return tasks.map(task => (
    <section className="ppt-passport-card" data-task-id={task.id} aria-label={task.title} key={task.id}>
      <div className="ppt-passport-line">
        <h4>{task.title}</h4>
        <span>截止 {monthDay(task.date)}</span>
        {task.restricted && <span className="ppt-passport-tag">舊資料</span>}
        <span className="ppt-passport-tag">{STATUS[task.status]}</span>
        {task.pending && <span>待送</span>}
      </div>
      <div className="ppt-passport-actions">
        {(history ? HISTORY : STATES).map(status => (
          <button type="button" className="ppt-button ppt-button--status" data-ppt-status={status} aria-pressed={status === task.status} key={status}
            disabled={disabled || task.incomplete || (task.restricted && status !== 'makeup')}
            onClick={() => onStatus(task.id, status)}>{STATUS[status]}</button>
        ))}
      </div>
    </section>
  ))
}

function CheckinTask({ task, disabled, onSave, feedback }) {
  const id = useId()
  const [draft, setDraft] = useState(null)
  const selected = draft?.status ?? task.status
  const [, icon] = STATUSES[task.status]
  const locked = disabled || task.incomplete
  const canSave = !locked && selected !== task.status && (!task.restricted || selected === 'makeup')

  async function save() {
    if (!canSave) return
    const result = await onSave(draft.base, selected)
    if (result === 'created' || result === 'ready' || result === 'changed') setDraft(null)
  }

  return <section className="ppt-passport-card ppt-passport-checkin" data-task-id={task.id} aria-label={task.title}>
    <h4>{task.title}</h4>
    <p className="ppt-passport-line">點收
      <span className="ppt-passport-checkin__status" data-status={icon}><LineIcon name={icon} />{STATUS[task.status]}</span>
      {task.restricted && <span className="ppt-passport-tag">舊資料</span>}
      {task.pending && !feedback && <span>待送</span>}
    </p>
    <label htmlFor={id}>改狀態</label>
    <select id={id} value={selected} disabled={locked} onChange={event => {
      const status = event.currentTarget.value
      setDraft(status === task.status ? null : { base: task, status })
    }}>
      {STATES.map(status => <option key={status} value={status}
        disabled={task.restricted && status !== 'makeup' && status !== task.status}>{STATUS[status]}</option>)}
    </select>
    <button type="button" className="ppt-button ppt-button--primary" disabled={!canSave} onClick={save}>儲存狀態</button>
    <div role="status" className="ppt-passport-checkin__feedback">
      {feedback?.refund > 0 ?
        <p className="ppt-passport-checkin__refund"><LineIcon name="ok" />存摺沖回原扣的 {digits(feedback.refund)} 分。</p> :
        feedback && <p>{feedback.outcome}{feedback.reason && `，${feedback.reason}`}</p>}
    </div>
  </section>
}

export default function PassportTasks({ model, date, today, supplement, disabled, onStatus, onBatch, onCheckinSave, checkinFeedback, correction }) {
  const batchDisabled = model.current.every(task => task.status === 'leave') ||
    model.current.some(task => task.incomplete || (task.restricted && task.status !== 'leave'))
  const checkin = model.checkinTask
  const current = model.current.filter(task => task.id !== checkin?.id)
  const history = model.history.filter(task => task.id !== checkin?.id)
  return (
    <div className="ppt-passport-tasks">
      {checkin && <CheckinTask key={checkin.id} task={checkin} disabled={disabled} onSave={onCheckinSave} feedback={checkinFeedback} />}
      {correction && <PassportCorrection {...correction} disabled={disabled || correction.disabled} />}
      <div className="ppt-passport-line">
        <h3>{date === today ? '今日任務' : monthDay(date) + ' 任務'}</h3>
        <button type="button" className="ppt-button" disabled={disabled || batchDisabled}
          onClick={event => onBatch(event.currentTarget)}>批次請假</button>
      </div>
      {!model.current.length && <p>{date === today ? '今日暫無任務' : '這一天暫無任務'}</p>}
      <TaskRows tasks={current} disabled={disabled} onStatus={onStatus} />
      {supplement}
      {history.length > 0 && (
        <>
          <h3>尚有未完成的歷史任務 <small>{history.length} 項</small></h3>
          <TaskRows tasks={history} history disabled={disabled} onStatus={onStatus} />
        </>
      )}
    </div>
  )
}
