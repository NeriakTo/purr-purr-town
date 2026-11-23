import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { closeDialog, dialogStack } from '../app/dialog-stack.js'
import { useDialogStack } from '../app/use-app.js'
import { installDialogGuards } from './dialog-guards.js'
import './ui.css'

// 視窗層：照堆疊畫出每一層。只有最上層可以操作，下層與背景都加 inert。
const BASE_LAYER = 50

// 背景或下層的 inert 拿掉之後才拿得到焦點；還沒拿掉時等下一個畫格再試一次。
function restoreFocus(target) {
  if (!target?.isConnected) return
  if (target.closest('[inert]')) {
    requestAnimationFrame(() => {
      if (target.isConnected && !target.closest('[inert]')) target.focus()
    })
    return
  }
  target.focus()
}

function DialogFrame({ entry, isTop, depth }) {
  const panelRef = useRef(null)
  const titleId = useId()

  // 開啟時把鍵盤焦點移進視窗本身（不直接落在某個按鈕上，免得 Enter 誤觸）。
  useLayoutEffect(() => {
    panelRef.current?.focus()
  }, [])

  return (
    <div className="ppt-dialog-backdrop" inert={!isTop} style={{ zIndex: BASE_LAYER + depth }}>
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-ppt-dialog={entry.id}
        className={`ppt-dialog ppt-dialog--${entry.size.toLowerCase()}`}
      >
        <header className="ppt-dialog__header">
          <h2 id={titleId} className="ppt-dialog__title">{entry.title}</h2>
          <button type="button" className="ppt-dialog__close" aria-label="關閉" onClick={() => closeDialog(entry.id)}>
            <span aria-hidden="true">×</span>
          </button>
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

  // 視窗開著時頁面不捲動。
  useEffect(() => {
    if (!hasDialogs) return undefined
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [hasDialogs])

  // 關閉後把焦點還給開啟它的元件。
  useLayoutEffect(() => {
    restoreFocus(dialogStack.takePendingFocus())
  }, [stack])

  return (
    <div className="ppt-dialogs">
      {stack.map((entry, index) => (
        <DialogFrame key={entry.id} entry={entry} isTop={index === stack.length - 1} depth={index} />
      ))}
    </div>
  )
}
