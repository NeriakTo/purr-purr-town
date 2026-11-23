// 共用視窗開著時的鍵盤與點擊規則（掛在 document 的捕獲階段，比 React 先收到事件）：
// - Esc 只關最上面那一層；Tab 與 Shift+Tab 只在最上層視窗裡循環。
// - 最上層視窗以外（背景與下層視窗）的點擊、按鍵一律攔下，程式派發的點擊也一樣。
// - 焦點跑到最上層視窗以外時拉回視窗。背景另外由視窗層加上 inert，拿不到焦點。

const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', 'iframe', '[contenteditable=""]', '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

const BLOCKED_EVENTS = [
  'click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup',
  'touchstart', 'touchend', 'keyup', 'keypress', 'submit',
]

// count 個控制項裡，從 current 往前或往後的下一個；current 是 -1 表示焦點不在任何控制項上。
export function nextFocusIndex(count, current, backwards) {
  if (count === 0) return -1
  if (current < 0) return backwards ? count - 1 : 0
  return (current + (backwards ? -1 : 1) + count) % count
}

export function focusableIn(panel) {
  return [...panel.querySelectorAll(FOCUSABLE)]
    .filter(element => !element.closest('[inert]') && element.getClientRects().length > 0)
}

function topPanel(doc, dialogs) {
  const top = dialogs.getStack().at(-1)
  return top ? doc.querySelector(`[data-ppt-dialog="${top.id}"]`) : null
}

function block(event) {
  event.preventDefault()
  event.stopPropagation()
}

function moveFocus(doc, panel, backwards) {
  const items = focusableIn(panel)
  const index = nextFocusIndex(items.length, items.indexOf(doc.activeElement), backwards)
  if (index < 0) panel.focus()
  else items[index].focus()
}

export function installDialogGuards(doc, dialogs) {
  function onKeyDown(event) {
    const panel = topPanel(doc, dialogs)
    if (!panel) return
    if (event.key === 'Escape') {
      block(event)
      dialogs.closeTop({ viaEscape: true })
    } else if (event.key === 'Tab') {
      block(event)
      moveFocus(doc, panel, event.shiftKey)
    } else if (!panel.contains(event.target)) {
      block(event)
    }
  }

  function onBackgroundEvent(event) {
    const panel = topPanel(doc, dialogs)
    if (panel && !panel.contains(event.target)) block(event)
  }

  function onFocusIn(event) {
    const panel = topPanel(doc, dialogs)
    if (panel && !panel.contains(event.target)) panel.focus()
  }

  const options = { capture: true, passive: false }
  doc.addEventListener('keydown', onKeyDown, options)
  for (const type of BLOCKED_EVENTS) doc.addEventListener(type, onBackgroundEvent, options)
  doc.addEventListener('focusin', onFocusIn, true)
  return () => {
    doc.removeEventListener('keydown', onKeyDown, options)
    for (const type of BLOCKED_EVENTS) doc.removeEventListener(type, onBackgroundEvent, options)
    doc.removeEventListener('focusin', onFocusIn, true)
  }
}
