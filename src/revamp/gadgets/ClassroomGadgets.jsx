import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlarmClock } from 'lucide-react'
import ReadErrorBoundary from '../app/ReadErrorBoundary.jsx'
import { useConfirmedRows } from '../app/use-app.js'
import FocusClock from './FocusClock.jsx'
import LuckyDraw from './LuckyDraw.jsx'
import { useFocusClock } from './use-focus-clock.js'
import './gadgets.css'

const TABS = [
  ['clock', '專注時鐘'],
  ['draw', '幸運抽籤'],
]

export default function ClassroomGadgets({ registerDismiss, watchClass }) {
  useLayoutEffect(watchClass, [watchClass])

  return (
    <div className="ppt-gadgets">
      <ReadErrorBoundary>
        <GadgetPanels registerDismiss={registerDismiss} />
      </ReadErrorBoundary>
    </div>
  )
}

function GadgetPanels({ registerDismiss }) {
  const id = useId()
  const [tab, setTab] = useState('clock')
  const [announcement, setAnnouncement] = useState('')
  const rows = useConfirmedRows('student')
  const students = useMemo(() => rows?.filter(row => row.value !== null).map(({ key, value }) => ({
    id: key.student_id,
    name: value.name ?? '',
    avatar: value.avatar ?? null,
  })), [rows])
  const clock = useFocusClock()
  const content = useRef(null)
  const scroll = useRef(null)
  const confirm = useRef(null)
  const clockTab = useRef(null)
  const drawTab = useRef(null)
  const previousFocus = useRef(null)
  const dismiss = clock.dismiss

  const focusDrawTab = useCallback(() => drawTab.current?.focus({ preventScroll: true }), [])

  useLayoutEffect(() => {
    const panel = content.current.closest('[data-ppt-dialog]')
    if (!clock.timeUp) {
      if (!previousFocus.current) return undefined
      const target = previousFocus.current
      previousFocus.current = null
      if (target.isConnected && panel.contains(target)) target.focus({ preventScroll: true })
      if (!panel.contains(document.activeElement) || document.activeElement === document.body) {
        (tab === 'clock' ? clockTab : drawTab).current?.focus({ preventScroll: true })
      }
      return undefined
    }
    const controls = content.current
    const closeButton = panel.querySelector('.ppt-dialog__close')
    previousFocus.current = document.activeElement
    controls.inert = true
    closeButton.inert = true
    registerDismiss(dismiss)
    confirm.current.focus({ preventScroll: true })

    return () => {
      controls.inert = false
      closeButton.inert = false
      registerDismiss(null)
    }
  }, [clock.timeUp, registerDismiss, dismiss, tab])

  function selectTab(next) {
    setTab(next)
    scroll.current.scrollTop = 0
  }

  function moveTab(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'clock' : event.key === 'End' ? 'draw' : tab === 'clock' ? 'draw' : 'clock'
    selectTab(next)
    const target = next === 'clock' ? clockTab : drawTab
    target.current.focus()
  }

  return (
    <>
      <div className="ppt-gadgets__content" ref={content}>
        <p className="ppt-gadgets__subtitle">上課小工具，讓課堂更順暢</p>
        <div className="ppt-gadgets__tabs" role="tablist">
          {TABS.map(([key, label]) => (
            <div
              key={key} ref={key === 'clock' ? clockTab : drawTab} role="tab"
              id={`${id}-${key}-tab`} aria-controls={`${id}-${key}`} aria-selected={tab === key}
              tabIndex={tab === key ? 0 : -1} onClick={() => selectTab(key)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  selectTab(key)
                } else moveTab(event)
              }}
            >
              {label}
            </div>
          ))}
        </div>
        <div ref={scroll} className="ppt-gadgets__scroll">
          <div role="tabpanel" id={`${id}-clock`} aria-labelledby={`${id}-clock-tab`} hidden={tab !== 'clock'}>
            <FocusClock clock={clock} />
          </div>
          <div role="tabpanel" id={`${id}-draw`} aria-labelledby={`${id}-draw-tab`} hidden={tab !== 'draw'}>
            <LuckyDraw students={students} announce={setAnnouncement} focusTab={focusDrawTab} />
          </div>
        </div>
      </div>
      <div className="ppt-gadgets__announcement" role="status" aria-atomic="true">{announcement}</div>
      {clock.timeUp && (
        <div className="ppt-gadgets__overlay">
          <div className="ppt-gadgets__alert" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-time-up`}>
            <AlarmClock size={48} aria-hidden="true" />
            <strong id={`${id}-time-up`} aria-hidden="true">時間到！</strong>
            <button ref={confirm} type="button" className="ppt-button ppt-gadgets__primary" onClick={dismiss}>好的</button>
          </div>
        </div>
      )}
    </>
  )
}
