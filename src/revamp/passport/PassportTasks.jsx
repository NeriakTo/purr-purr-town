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

export default function PassportTasks({ model, date, today, supplement, disabled, onStatus, onBatch }) {
  const batchDisabled = model.current.every(task => task.status === 'leave') ||
    model.current.some(task => task.incomplete || (task.restricted && task.status !== 'leave'))
  return (
    <div className="ppt-passport-tasks">
      <div className="ppt-passport-line">
        <h3>{date === today ? '今日任務' : monthDay(date) + ' 任務'}</h3>
        <button type="button" className="ppt-button" disabled={disabled || batchDisabled}
          onClick={event => onBatch(event.currentTarget)}>批次請假</button>
      </div>
      {!model.current.length && <p>{date === today ? '今日暫無任務' : '這一天暫無任務'}</p>}
      <TaskRows tasks={model.current} disabled={disabled} onStatus={onStatus} />
      {supplement}
      {model.history.length > 0 && (
        <>
          <h3>尚有未完成的歷史任務 <small>{model.history.length} 項</small></h3>
          <TaskRows tasks={model.history} history disabled={disabled} onStatus={onStatus} />
        </>
      )}
    </div>
  )
}
