// 共用視窗開著時的鍵盤與點擊規則（掛在 document 的捕獲階段，比 React 先收到事件）：
// - Esc 只關最上面那一層，按住不放時重複送出的 Esc 不再關；Tab 與 Shift+Tab 只在最上層視窗裡循環。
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

// 停用的（含被停用的 fieldset 包住的）、在 inert 裡的、沒有版面矩形的、被 visibility 隱藏的都不算。
// visibility 會往下繼承，看元件自己的計算值就涵蓋上層被隱藏的情況。
function canTakeFocus(element) {
  if (element.matches(':disabled') || element.closest('[inert]')) return false
  if (element.getClientRects().length === 0) return false
  const { visibility } = element.ownerDocument.defaultView.getComputedStyle(element)
  return visibility !== 'hidden' && visibility !== 'collapse'
}

export function focusableIn(panel) {
  return [...panel.querySelectorAll(FOCUSABLE)].filter(canTakeFocus)
}

function topPanel(doc, dialogs) {
  const top = dialogs.getStack().at(-1)
  return top ? doc.querySelector(`[data-ppt-dialog="${top.id}"]`) : null
}

function block(event) {
  event.preventDefault()
  event.stopPropagation()
}

// 原生 Tab 已被攔下，所以 focus() 之後要確認焦點真的移過去；沒移過去就往同方向找下一個，
// 最多繞一圈（繞回原本那一個也算，只有一個控制項時照舊停在它上面）。全部放不上去就放到視窗本身。
function moveFocus(doc, panel, backwards) {
  const items = focusableIn(panel)
  let index = items.indexOf(doc.activeElement)
  for (let tried = 0; tried < items.length; tried++) {
    index = nextFocusIndex(items.length, index, backwards)
    items[index].focus()
    if (doc.activeElement === items[index]) return
  }
  panel.focus()
}

export function installDialogGuards(doc, dialogs) {
  function onKeyDown(event) {
    const panel = topPanel(doc, dialogs)
    if (!panel) return
    if (event.key === 'Escape') {
      // 按住 Esc 時瀏覽器會重複送出按下事件（repeat 為真）：照樣攔下，但不再關視窗，免得一次長按連關好幾層。
      block(event)
      if (!event.repeat) dialogs.closeTop({ viaEscape: true })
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
