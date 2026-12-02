import { useEffect, useLayoutEffect, useRef } from 'react'
import LineIcon from '../plaza/LineIcon.jsx'
import { MORE_ITEMS } from './today-entries.js'

// 任務卡的「更多」選單：寬 220，右緣對齊「更多」右緣，從鈕下方往下開，視窗下方放不下時改往上開。
// 選單放在欄框裡、任務卡清單（欄內捲動區）的外面，才不會被捲動區裁掉；位置對著欄框算。
// 打開時焦點移到第一項；上下鍵、Home、End 在項目間移動；Esc 關閉並把焦點還給「更多」；
// Tab 關閉後從「更多」接著往下走；點選單外、視窗改變大小時關閉（捲動卡片清單由使用的畫面關）。
// 選了一項：先關選單，再開那一項的視窗，視窗關閉後焦點回到「更多」。
const GAP = 4
const MENU_ITEMS = '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)'

export default function MoreMenu({ card, opener, onClose, trackingOpen, trackingAvailable, onToggleTracking, writeReason }) {
  const menuRef = useRef(null)

  // 畫出來之後、上色之前定位：量選單的高與「更多」的位置，換算成欄框裡的座標。
  useLayoutEffect(() => {
    const menu = menuRef.current
    const area = menu?.offsetParent
    if (!area) return
    const box = area.getBoundingClientRect()
    const button = opener.getBoundingClientRect()
    const height = menu.offsetHeight
    const below = button.bottom + GAP
    const above = button.top - GAP - height
    const top = below + height > document.documentElement.clientHeight && above >= 0 ? above : below
    menu.style.top = `${top - box.top - area.clientTop}px`
    menu.style.right = `${box.left + area.clientLeft + area.clientWidth - button.right}px`
    const first = menu.querySelector(MENU_ITEMS) ?? menu
    first.focus({ preventScroll: true })
  }, [opener])

  useEffect(() => {
    function handlePointerDown(event) {
      if (menuRef.current?.contains(event.target) || opener.contains(event.target)) return
      onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('resize', onClose)
    }
  }, [opener, onClose])

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      opener.focus()
      onClose()
      return
    }
    if (event.key === 'Tab') {
      // 不攔下 Tab：焦點先回到「更多」，Tab 照常從「更多」往下（或往上）走。
      opener.focus()
      onClose()
      return
    }
    const items = [...menuRef.current.querySelectorAll(MENU_ITEMS)]
    const index = items.indexOf(document.activeElement)
    const last = items.length - 1
    const next = { ArrowDown: index >= last ? 0 : index + 1, ArrowUp: index <= 0 ? last : index - 1, Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    items[next]?.focus()
  }

  return (
    <div ref={menuRef} className="ppt-today-menu" role="menu" tabIndex={-1} aria-labelledby={opener.id} onKeyDown={handleKeyDown}>
      {MORE_ITEMS.map(item => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          tabIndex={-1}
          disabled={Boolean(writeReason && ['correction', 'edit', 'void'].includes(item.key)) ||
            (item.key === 'edit' && !card.edit)}
          className={`ppt-button ppt-button--flat ppt-today-menu__item${item.key === 'void' ? ' ppt-button--caution' : ''}`}
          onClick={() => {
            onClose()
            item.open(card, opener)
          }}
        >
          {item.label}
        </button>
      ))}
      <button type="button" role="menuitemcheckbox" aria-checked={trackingOpen} tabIndex={-1}
        disabled={!trackingAvailable && !trackingOpen}
        className="ppt-button ppt-button--flat ppt-today-menu__item ppt-today-menu__tracking"
        onClick={() => {
          onToggleTracking()
          opener.focus({ preventScroll: true })
          onClose()
        }}>
        訂正追蹤{trackingOpen && <LineIcon name="ok" />}
      </button>
    </div>
  )
}
