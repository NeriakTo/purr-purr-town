import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { dialogStack } from '../app/dialog-stack.js'
import { useDialogStack } from '../app/use-app.js'
import { installDialogGuards } from './dialog-guards.js'
import { AppearanceIcon } from './AppearanceIcon.jsx'
import './ui.css'

// 視窗層：照堆疊畫出每一層。只有最上層可以操作，下層與背景都加 inert。
const BASE_LAYER = 50

// 試著把焦點放上去，真的放上去了才算數（已卸載、停用、隱藏、還在 inert 裡的元件都放不上去）。
function tryFocus(element, options) {
  if (!element?.isConnected) return false
  element.focus(options)
  return element.ownerDocument.activeElement === element
}

// 開啟它的元件回不去時的去處：下面還有一層就放到那一層的視窗本身；沒有下一層就放到頁面區目前那一頁，
// 那一頁也不在時（例如錯誤畫面）放到頁面區本身。不放到頁首同步指示或橫幅按鈕，那兩處會隨同步狀態換掉。
function fallbackFocusTarget() {
  const below = dialogStack.getStack().at(-1)
  if (below) return document.querySelector(`[data-ppt-dialog="${below.id}"]`)
  return document.querySelector('section.ppt-page') ?? document.querySelector('main.ppt-pages')
}

// 去處是一整塊區域，放上焦點時不捲動畫面。
const FALLBACK_FOCUS = Object.freeze({ preventScroll: true })

// 關閉後還焦點：先還給開啟它的元件，放不上去就改放到 fallbackFocusTarget 那裡。
// 背景或下層的 inert 拿掉之後才拿得到焦點；開啟者或去處還在 inert 裡時，等下一個畫格再試一次，
// 那之間視窗又有開關就不搶（新的開關自己會處理焦點）。
function restoreFocus(target) {
  if (tryFocus(target)) return
  const openerWaitsForInert = Boolean(target?.isConnected && target.closest('[inert]'))
  if (!openerWaitsForInert && tryFocus(fallbackFocusTarget(), FALLBACK_FOCUS)) return
  const stackAtClose = dialogStack.getStack()
  requestAnimationFrame(() => {
    if (dialogStack.getStack() !== stackAtClose) return
    if (!tryFocus(target)) tryFocus(fallbackFocusTarget(), FALLBACK_FOCUS)
  })
}

function DialogFrame({ entry, isTop, depth }) {
  const panelRef = useRef(null)
  const titleId = useId()

  // 預設聚焦視窗，只有明確指定安全操作時才直接聚焦該控制項。
  const { initialFocus, look } = entry
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!initialFocus || !tryFocus(panel?.querySelector(initialFocus), FALLBACK_FOCUS)) panel?.focus()
  }, [initialFocus])

  // 精簡小框使用 alertdialog，採用共用外觀時加上含關閉鈕的標題列。
  // 遮罩、層級、inert、data-ppt-dialog 與開啟時的焦點都和一般視窗相同。
  if (entry.variant === 'compact') {
    const title = <h2 id={titleId} className="ppt-dialog--compact__title">{entry.title}</h2>
    return (
      <div className={`ppt-dialog-backdrop${look ? ' ppt-look-dialog-scrim' : ''}`} inert={!isTop} style={{ zIndex: BASE_LAYER + depth }}>
        <section
          ref={panelRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-ppt-dialog={entry.id}
          className={`ppt-dialog ppt-dialog--compact${look ? ' ppt-look-dialog-compact' : ''}`}
        >
          {look ? <header className="ppt-look-dialog-compact__head">
            {title}
            <button type="button" className="ppt-look-icon-btn ppt-look-dialog-compact__close" aria-label="關閉"
              onClick={() => dialogStack.requestClose(entry.id)}><span aria-hidden="true">×</span></button>
          </header> : title}
          {entry.content !== null && <div className="ppt-dialog--compact__body">{entry.content}</div>}
        </section>
      </div>
    )
  }

  const fullscreen = entry.variant === 'fullscreen'
  const title = <h2 id={titleId} className="ppt-dialog__title">{entry.titleIcon}{entry.title}</h2>
  return (
    <div className={['ppt-dialog-backdrop', fullscreen && 'ppt-dialog-backdrop--fullscreen', look && 'ppt-look-dialog-scrim'].filter(Boolean).join(' ')}
      inert={!isTop} style={{ zIndex: BASE_LAYER + depth }}>
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-ppt-dialog={entry.id}
        className={`ppt-dialog ppt-dialog--${fullscreen ? 'fullscreen' : entry.size.toLowerCase()}${look ? ' ppt-look-dialog-frame' : ''}`}
      >
        <header className="ppt-dialog__header">
          {entry.titleDetail ? <div className="ppt-dialog__headline">{title}{entry.titleDetail}</div> : title}
          <button type="button" className={look ? "ppt-dialog__close ppt-look-icon-btn" : "ppt-dialog__close"} aria-label={entry.closeLabel ?? '關閉'} onClick={() => dialogStack.requestClose(entry.id)}>
            <span aria-hidden="true">×</span>
            {fullscreen && <span className="ppt-dialog__close-label">關閉</span>}
          </button>
          {entry.backLabel && <button type="button" className={(fullscreen ? 'ppt-look-btn' : 'ppt-button') + ' ppt-dialog__back'}
            onClick={() => dialogStack.requestClose(entry.id)}>{fullscreen && <AppearanceIcon><path d="m15 6-6 6 6 6" /></AppearanceIcon>}{entry.backLabel}</button>}
        </header>
        {entry.content !== null && <div className="ppt-dialog__body">{entry.content}</div>}
      </section>
    </div>
  )
}

export default function DialogLayer() {
  const stack = useDialogStack()
  const hasDialogs = stack.length > 0

  useEffect(() => installDialogGuards(document, dialogStack), [])

  // 在畫面更新前鎖住捲動。有佔位捲軸時保留原本的空間，讓背景維持同寬。
  useLayoutEffect(() => {
    if (!hasDialogs) return undefined
    const { body, documentElement: root } = document
    const previousOverflow = body.style.overflow
    const previousGutter = root.style.scrollbarGutter
    if (window.innerWidth > root.clientWidth && getComputedStyle(root).scrollbarGutter === 'auto') {
      root.style.scrollbarGutter = 'stable'
    }
    body.style.overflow = 'hidden'
    return () => {
      body.style.overflow = previousOverflow
      root.style.scrollbarGutter = previousGutter
    }
  }, [hasDialogs])

  // 關閉後把焦點還給開啟它的元件。只在真的有視窗關掉時才動焦點；開啟時焦點由新視窗自己拿。
  const shownStack = useRef(stack)
  useLayoutEffect(() => {
    const closedAny = shownStack.current.some(entry => !stack.includes(entry))
    shownStack.current = stack
    const target = dialogStack.takePendingFocus()
    if (closedAny) restoreFocus(target)
  }, [stack])

  return (
    <div className="ppt-dialogs">
      {stack.map((entry, index) => (
        <DialogFrame key={entry.id} entry={entry} isTop={index === stack.length - 1} depth={index} />
      ))}
    </div>
  )
}
