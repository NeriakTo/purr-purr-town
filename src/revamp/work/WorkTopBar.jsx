import { useEffect, useId, useRef, useState } from 'react'
import { appStore, navigateTo, PAGES } from '../app/app-store.js'
import { dialogStack } from '../app/dialog-stack.js'
import { openFunction } from '../app/function-entry.js'
import { FUNCTIONS } from '../app/functions.js'
import { ConnectionIndicator } from '../attention/SyncNotices.jsx'
import { FUNCTION_ICONS } from '../map/map-icons.js'
import { machineDate, useDeviceDate } from '../map/today.js'
import LineIcon from '../plaza/LineIcon.jsx'
import Icon from '../ui/Icon.jsx'
import { NO_TASKS, ratePercent } from './completion-rate.js'
import { useCompletionRate } from './use-completion-rate.js'
import { BACK_TO_LIST_LARGE_ICON, MAP_BUTTON_ICON, STUDENT_CHECKIN_ICON } from './work-icons.js'
import { usePinState } from '../pin/use-pin-state.js'
import { pinGate } from '../pin/pin-gate.js'
import { ensurePinUnlocked } from '../pin/ensure-pin.js'
import { openStudentEntry } from '../student-mode/open-student-mode.js'
import './work-topbar.css'

const DIALOG_FUNCTIONS = FUNCTIONS.filter(item => item.kind === 'dialog')
const TOP_CODES = ['tasks', 'shop', 'comments']
const TOP_FUNCTIONS = TOP_CODES.map(code => DIALOG_FUNCTIONS.find(item => item.code === code))
const MENU_FUNCTIONS = DIALOG_FUNCTIONS.filter(item => !TOP_CODES.includes(item.code))

function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

function FunctionButton({ item: { code, name }, desktop, onOpen = openFrom }) {
  return <button type="button" className={desktop ? 'ppt-look-btn ppt-look-btn--top ppt-work-topbar__desktop' : 'ppt-work-topbar__item' }
    title={name} aria-label={name} data-ppt-function={code} onClick={onOpen(code)}>
    <Icon {...FUNCTION_ICONS[code]} width={30} height={22} /><span className="ppt-look-fn-text">{name}</span>
  </button>
}

function StudentButton({ desktop, available, returnFocus }) {
  return <button type="button" className={desktop ? 'ppt-look-btn ppt-look-btn--top ppt-work-topbar__desktop' : 'ppt-work-topbar__item' }
    title="進入學生點收模式" aria-label="學生點收" disabled={!available} onClick={event => void openStudentEntry(returnFocus?.current ?? event.currentTarget)}>
    <Icon {...STUDENT_CHECKIN_ICON} width={30} height={22} /><span className="ppt-look-fn-text">學生點收</span>
  </button>
}

function BackButton({ desktop, onOpen = openFrom }) {
  return <button type="button" className={desktop ? 'ppt-look-btn ppt-look-btn--top ppt-work-topbar__desktop' : 'ppt-work-topbar__item'}
    data-ppt-function="back-to-list" title="返回村莊列表" aria-label="返回列表" onClick={onOpen('back-to-list')}>
    <Icon {...BACK_TO_LIST_LARGE_ICON} width={30} height={22} /><span className="ppt-look-fn-text">返回列表</span>
  </button>
}

function MoreFunctions({ available }) {
  const [open, setOpen] = useState(false)
  const holder = useRef(null)
  const trigger = useRef(null)
  const id = useId()
  useEffect(() => {
    if (!open) return undefined
    function onOutside(event) {
      if (!dialogStack.getStack().length && !holder.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onOutside)
    const unsubscribe = dialogStack.subscribe(() => {
      if (dialogStack.getStack().some(dialog => dialog.returnFocus === trigger.current)) setOpen(false)
    })
    return () => {
      unsubscribe()
      document.removeEventListener('pointerdown', onOutside)
    }
  }, [open])

  const openFromMenu = code => () => openFunction(code, { returnFocus: trigger.current })

  return <div className="ppt-work-topbar__mobile" ref={holder} onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return
    event.stopPropagation()
    event.preventDefault()
    setOpen(false)
    trigger.current?.focus()
  }}>
    <button ref={trigger} className="ppt-look-btn ppt-look-btn--top ppt-work-topbar__menu-toggle" type="button"
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}>
      更多功能
      <LineIcon name="chevD" />
    </button>
    {open && <div id={id} className="ppt-work-topbar__menu">
      <div className="ppt-work-topbar__narrow">
        {TOP_FUNCTIONS.map(item => <FunctionButton key={item.code} item={item} onOpen={openFromMenu} />)}
        <StudentButton available={available} returnFocus={trigger} />
        <BackButton onOpen={openFromMenu} />
      </div>
      {MENU_FUNCTIONS.map(item => <FunctionButton key={item.code} item={item} onOpen={openFromMenu} />)}
    </div>}
  </div>
}

export default function WorkTopBar({ classroomName, summary, onOpenConnection, studentEntryAvailable }) {
  const rate = useCompletionRate()
  const today = useDeviceDate()
  const pin = usePinState()
  const unlocked = pin === 'unlocked'
  const pinLabel = unlocked ? '已解鎖' : '已鎖上'
  const loaded = rate !== undefined
  function togglePin(event) {
    if (unlocked) {
      void pinGate.lock()
      return
    }
    const { db, scope, login } = appStore.getState()
    if (scope && login) void ensurePinUnlocked({
      db, scope: { ...scope, login, teacherName: login.teacherName }, reason: pinLabel, returnFocus: event.currentTarget,
    })
  }
  return (
    <div className="ppt-work-topbar">
      <div className="ppt-work-topbar__card">
        <button type="button" className="ppt-work-topbar__map" aria-label="回到小鎮地圖" title="回到小鎮地圖" onClick={() => navigateTo(PAGES.map)}>
          <Icon {...MAP_BUTTON_ICON} />
        </button>
        <div className="ppt-work-topbar__name-col">
          <div className="ppt-class-name" title={classroomName || undefined}>{classroomName}</div>
          <time dateTime={machineDate(today)}>{today}（{'日一二三四五六'[new Date(machineDate(today) + 'T00:00:00').getDay()]}）</time>
        </div>
      </div>
      <div className="ppt-work-topbar__status">
        <div className="ppt-work-topbar__rate">
          <span className="ppt-work-topbar__rate-label">達成率</span>
          <span className="ppt-work-topbar__bar" aria-hidden="true">
            {loaded && <i className="ppt-work-topbar__fill" style={{ width: `${rate === NO_TASKS ? 0 : rate * 100}%` }} />}
          </span>
          <span className="ppt-work-topbar__rate-value">{loaded ? `${ratePercent(rate)}%` : ''}</span>
        </div>
        {summary && <ConnectionIndicator summary={summary} onOpenConnection={onOpenConnection} />}
        {(unlocked || pin === 'locked') && <button type="button" className="ppt-look-icon-btn ppt-work-topbar__fn--lock"
          aria-label={pinLabel} title={pinLabel} onClick={togglePin}>
          <svg className="ppt-look-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <rect x="5" y="10" width="14" height="11" rx="2" />
            <path d={unlocked ? 'M8 10V7a4 4 0 0 1 8 0m-4 7v3' : 'M8 10V7a4 4 0 0 1 8 0v3m-4 4v3'} />
          </svg>
        </button>}
      </div>
      <nav className="ppt-work-topbar__nav" aria-label="功能">
        {TOP_FUNCTIONS.map(item => <FunctionButton key={item.code} item={item} desktop />)}
        <StudentButton desktop available={studentEntryAvailable} />
        <BackButton desktop />
        <MoreFunctions available={studentEntryAvailable} />
      </nav>
    </div>
  )
}
