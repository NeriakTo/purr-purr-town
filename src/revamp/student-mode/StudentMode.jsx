import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import { machineDate, useDeviceDate } from '../map/today.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import Icon from '../ui/Icon.jsx'
import LookChoice from '../ui/LookChoice.jsx'
import { STUDENT_CHECKIN_ICON } from '../work/work-icons.js'
import { useStudentModeData } from './student-mode-data.js'
import { DEFAULT_INTENT, INTENTS, memberGroups, sendStatus, todayTasks } from './student-mode-model.js'
import { useStudentSubmissions } from './use-student-submissions.js'
import './student-mode.css'

function Choices({ label, items, value, onChange, disabled = false, className = '' }) {
  const id = useId()
  const Choice = label ? 'label' : LookChoice
  return (
    <div className={`ppt-student-mode__choices ${className}`} role="radiogroup" aria-labelledby={label ? id : undefined}>
      {label && <span id={id}>{label}</span>}
      <div className={label ? 'ppt-look-seg' : 'ppt-student-mode__intent-options'}>
      {items.map(([key, text]) => (
        <Choice key={JSON.stringify(key)} className={`ppt-button ppt-student-mode__choice${label ? ' ppt-look-seg__item' : ''}`}
          {...(label ? {} : { as: 'label', selected: key === value })}>
          <input type="radio" disabled={disabled} name={id} checked={key === value} onChange={() => onChange(key)} />
          <span>{text}</span>
        </Choice>
      ))}
      </div>
    </div>
  )
}

function TopBar({ name, date, send, onExit }) {
  const [, month, day] = date.split('/')
  return (
    <header className="ppt-student-mode__top">
      <span className="ppt-student-mode__top-icon"><Icon {...STUDENT_CHECKIN_ICON} width={30} height={22} /></span>
      <h1>學生點收</h1>
      <div className="ppt-student-mode__class">
        <strong>{name}</strong>
        <time dateTime={machineDate(date)}>{Number(month)}/{Number(day)} 今天</time>
      </div>
      {send && (
        <span className={`ppt-student-mode__send ppt-look-pill ppt-look-pill--${send.icon === 'ok' ? 'mint' : 'sky'}`}>
          <LineIcon name={send.icon} />{send.text}</span>
      )}
      <button className="ppt-button ppt-student-mode__exit ppt-look-btn" type="button" title="退出要輸入老師密碼"
        onClick={event => onExit(event.currentTarget)}>
        <AppearanceIcon><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7M12 14.5v2.5" /></AppearanceIcon>退出
      </button>
    </header>
  )
}

function MemberCard({ member, status, onActivate }) {
  return (
    <button
      type="button" className="ppt-button ppt-student-mode__card" data-card-state={status.kind} data-card-status={status.status} data-seat={member.seat}
      aria-disabled={status.disabled || undefined}
      tabIndex={status.disabled ? -1 : undefined}
      title={status.disabled ? undefined : '點了記成底部選的那一種'}
      onClick={() => { if (!status.disabled) onActivate(member) }}
    >
      <span className="ppt-student-mode__identity">
        {member.seat != null && <span>{member.seat}</span>}
        <Avatar value={member.avatar} displaySize={64} preferHighDensity />
      </span>
      <strong>{member.name}</strong>
      <span className="ppt-student-mode__status"><LineIcon name={status.icon} /><span>{status.text}</span></span>
    </button>
  )
}

function TaskCards({ modeId, active, db, data, date, taskId, team, groups, intent, tracking }) {
  const [announcements, setAnnouncements] = useState([])
  const sequence = useRef(0)
  const members = useMemo(() => groups.flatMap(group => group.members), [groups])
  const announce = useCallback(({ seat, name }, text) => {
    const key = ++sequence.current
    const message = [seat, name, text].filter(value => value != null).join(' ')
    setAnnouncements(previous => [...previous, { key, message }])
  }, [])
  const announcement = announcements[0]
  useEffect(() => {
    if (!announcement) return undefined
    const timer = setTimeout(() => setAnnouncements(previous => previous.slice(1)), 1000)
    return () => clearTimeout(timer)
  }, [announcement])
  const { statusOf, activate } = useStudentSubmissions({ modeId, active, db, data, date, taskId, team, members, intent, announce, tracking })
  return (
    <>
      <div className="ppt-student-mode__announcement" role="status" aria-live="polite" aria-atomic="true">
        {announcement && <span key={announcement.key}>{announcement.message}</span>}
      </div>
      <div className="ppt-student-mode__teams">{groups.map(group => (
        <section key={group.id ?? ''} className="ppt-student-mode__team" data-team={group.id ?? ''}>
          <h2>{group.name}</h2>
          <div className="ppt-student-mode__grid">
            {group.members.map(member => (
              <MemberCard key={member.id} member={member} status={statusOf(member.id)} onActivate={activate} />
            ))}
          </div>
        </section>
      ))}</div>
    </>
  )
}

function ClassView({ modeId, active, db, data, summary, deviceDate, onExit, status, retry }) {
  const date = machineDate(deviceDate)
  const seen = useRef(null)
  const [tracking] = useState(() => ({ seen, latest: new Map(), guards: new Map() }))
  const [selection, setSelection] = useState({ task: null, team: null, intent: DEFAULT_INTENT })
  const rows = data?.rows
  const tasks = useMemo(() => todayTasks(rows ?? [], date), [rows, date])
  const roster = useMemo(() => memberGroups(rows ?? []), [rows])
  const knownStudents = useMemo(() => new Set((rows ?? []).filter(row => row.entity === 'student' &&
    !row.incomplete && row.key?.student_id).map(row => row.key.student_id)), [rows])
  const task = tasks.find(item => item.id === selection.task) ?? tasks[0]
  const team = roster.teams.find(item => item.id === selection.team) ?? null
  const groups = useMemo(() => team ? [team] : [...roster.teams, roster.ungrouped]
    .filter(group => group.members.length), [roster, team])
  const classroom = rows?.find(row => row.entity === 'class' && row.key.class_id === active.classId && !row.incomplete)
  const available = Boolean(data && task)
  const writeReason = data?.policy.reason
  const empty = data && (classroom || data.state.readSyncedSeq > 0) && !task && !data.state.notCreated
  const taskId = task?.id ?? null
  const teamId = team?.id ?? null
  // 作業消失或跨日時即清掉失效的選擇，之後讀回舊列也不會跳回去。
  if (data && (selection.task !== taskId || selection.team !== teamId || selection.date !== date)) {
    setSelection({ task: taskId, team: teamId, date, intent: selection.task === taskId && selection.date === date
      ? selection.intent : DEFAULT_INTENT })
  }

  return (
    <div className="ppt-student-mode">
      <div className="ppt-student-mode__scroll">
        <div className="ppt-student-mode__content">
          <TopBar name={classroom?.value?.name} date={deviceDate}
            send={data && sendStatus(data.queue, summary, Boolean(writeReason), knownStudents)} onExit={onExit} />
          <main className="ppt-student-mode__body">
            {status === 'loading' && <p role="status">讀取中</p>}
            {status === 'error' && <>
              <p role="alert">讀不到班級資料</p>
              <button type="button" className="ppt-button" onClick={retry}>再試一次</button>
            </>}
            {writeReason && <p role="status">{writeReason}</p>}
            {empty && <p className="ppt-student-mode__empty">今天沒有要收的作業</p>}
            {available && (
              <>
                <div className="ppt-student-mode__pick">
                  <Choices label="今天的作業" items={tasks.map(item => [item.id, item.title])} value={taskId}
                    onChange={id => setSelection({ ...selection, task: id, intent: DEFAULT_INTENT })} />
                  <Choices label="看哪一隊" items={[[null, '全班'], ...roster.teams.map(group => [group.id, group.name])]} value={teamId}
                    onChange={id => setSelection({ ...selection, team: id })} />
                </div>
                <TaskCards key={JSON.stringify([date, taskId, teamId])}
                  {...{ modeId, active, db, data, date, taskId, groups, tracking }} team={teamId} intent={selection.intent} />
              </>
            )}
          </main>
        </div>
      </div>
      {available && (
        <footer className="ppt-student-mode__footer">
          <span>先選再點同學</span>
          <Choices disabled={Boolean(writeReason)} className="ppt-student-mode__intents" items={INTENTS} value={selection.intent}
            onChange={intent => setSelection({ ...selection, intent })} />
        </footer>
      )}
    </div>
  )
}

// 入口提供目前班級與退出回呼。回呼收到按鈕，供呼叫端完成退出流程後還焦。
export default function StudentMode({ scope, onExit }) {
  const { active, db, data, summary, status, retry } = useStudentModeData(scope)
  const deviceDate = useDeviceDate()
  if (!active) return null
  return <ClassView modeId={scope.id} key={scope.id} {...{ active, db, data, summary, deviceDate, onExit, status, retry }} />
}
