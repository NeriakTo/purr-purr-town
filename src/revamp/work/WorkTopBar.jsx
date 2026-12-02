import { useEffect, useId, useRef, useState } from 'react'
import { appStore, navigateTo, PAGES } from '../app/app-store.js'
import { dialogStack } from '../app/dialog-stack.js'
import { openFunction } from '../app/function-entry.js'
import { FUNCTIONS } from '../app/functions.js'
import { ConnectionIndicator } from '../attention/SyncNotices.jsx'
import { FUNCTION_ICONS } from '../map/map-icons.js'
import { machineDate, useDeviceDate } from '../map/today.js'
import Icon from '../ui/Icon.jsx'
import { NO_TASKS, ratePercent } from './completion-rate.js'
import { useCompletionRate } from './use-completion-rate.js'
import { BACK_TO_LIST_LARGE_ICON, MAP_BUTTON_ICON, STUDENT_CHECKIN_ICON } from './work-icons.js'
import { usePinState } from '../pin/use-pin-state.js'
import { pinGate } from '../pin/pin-gate.js'
import { ensurePinUnlocked } from '../pin/ensure-pin.js'
import { openStudentEntry } from '../student-mode/open-student-mode.js'
import '../map/band.css'
import './work-topbar.css'

// 工作畫面的頁首：第 4 版深色切面（外觀類別和地圖頁頂列共用 map/band.css）。
// 左邊白卡由左到右是地圖鈕、班名欄（上：班名；下：進度條）、達成率、同步指示、鈴鐺的位置；
// 中間留一段小島的空位；右邊是九個功能、PIN 鎖、學生點收與返回列表。
// 九個功能與返回列表都呼叫 openFunction(代號, { returnFocus })，不自己開視窗、不自己切頁。
// 達成率讀到之前不畫百分比與填色（格子照留），不先閃 0%。
const DIALOG_FUNCTIONS = FUNCTIONS.filter(item => item.kind === 'dialog')

function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

function FunctionButton({ item: { code, name }, desktop, onOpen = openFrom }) {
  return <button type="button" className={'ppt-band-button ppt-work-topbar__fn' + (desktop ? ' ppt-work-topbar__desktop' : '')}
    data-ppt-function={code} onClick={onOpen(code)}>
    <Icon {...FUNCTION_ICONS[code]} />
    {name}
  </button>
}

function StudentButton({ desktop, available, returnFocus }) {
  return <button type="button" className={'ppt-band-button ppt-work-topbar__fn' + (desktop ? ' ppt-work-topbar__desktop' : '')}
    title="進入學生點收模式" disabled={!available} onClick={event => void openStudentEntry(returnFocus?.current ?? event.currentTarget)}>
    <Icon {...STUDENT_CHECKIN_ICON} />
    學生點收
  </button>
}

function MobileFunctions({ available }) {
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
    setOpen(false)
    trigger.current?.focus()
  }}>
    <button ref={trigger} className="ppt-band-button ppt-work-topbar__fn ppt-work-topbar__menu-toggle" type="button"
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}>
      <span aria-hidden="true">☰</span>
      功能選單
    </button>
    {open && <div id={id} className="ppt-work-topbar__menu">
      {DIALOG_FUNCTIONS.map(item => <FunctionButton key={item.code} item={item} onOpen={openFromMenu} />)}
      <StudentButton available={available} returnFocus={trigger} />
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
    <div className="ppt-band ppt-work-topbar">
      <div className="ppt-band-card ppt-work-topbar__card">
        <button type="button" className="ppt-work-topbar__map" title="回到小鎮地圖" onClick={() => navigateTo(PAGES.map)}>
          <Icon {...MAP_BUTTON_ICON} />
          地圖
        </button>
        <div className="ppt-work-topbar__mid">
          <div className="ppt-work-topbar__name-col">
            <div className="ppt-class-name" title={classroomName || undefined}>{classroomName}</div>
            <div className="ppt-work-topbar__bar" aria-hidden="true">
              {loaded && <i className="ppt-work-topbar__fill" style={{ width: `${rate === NO_TASKS ? 0 : rate * 100}%` }} />}
            </div>
          </div>
          <div className="ppt-work-topbar__rate">
            <span className="ppt-work-topbar__rate-label">達成率</span>
            <span className="ppt-work-topbar__rate-value">{loaded ? `${ratePercent(rate)}%` : ''}</span>
          </div>
        </div>
        <div className="ppt-work-topbar__status">
          {summary && <div className="ppt-work-topbar__waiting">
            {summary.offline && summary.q > 0 && <time dateTime={machineDate(today)}>{today}</time>}
            <ConnectionIndicator summary={summary} onOpenConnection={onOpenConnection} />
          </div>}
        </div>
      </div>
      <div className="ppt-work-topbar__island" aria-hidden="true" />
      <div className="ppt-work-topbar__nav">
        {DIALOG_FUNCTIONS.map(item => <FunctionButton key={item.code} item={item} desktop />)}
        <MobileFunctions available={studentEntryAvailable} />
        {(unlocked || pin === 'locked') && <button type="button" className="ppt-band-button ppt-work-topbar__fn ppt-work-topbar__fn--lock" title={pinLabel} onClick={togglePin}>
          <span className="ppt-icon ppt-work-topbar__lock-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <rect x="5" y="10" width="14" height="11" rx="2" />
              <path d={unlocked ? 'M8 10V7a4 4 0 0 1 8 0m-4 7v3' : 'M8 10V7a4 4 0 0 1 8 0v3m-4 4v3'} />
            </svg>
          </span>
          {pinLabel}
        </button>}
        <StudentButton desktop available={studentEntryAvailable} />
        <button type="button" className="ppt-band-button ppt-work-topbar__fn" data-ppt-function="back-to-list" title="返回村莊列表" onClick={openFrom('back-to-list')}>
          <Icon {...BACK_TO_LIST_LARGE_ICON} />
          返回列表
        </button>
      </div>
    </div>
  )
}
