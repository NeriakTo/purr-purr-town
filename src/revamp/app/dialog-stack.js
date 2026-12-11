// 共用視窗的堆疊（狀態）。畫面由 ui/DialogLayer.jsx 照這份堆疊畫出來。
// 開啟時記下要歸還焦點的元件；關閉後由視窗層在背景解除停用之後把焦點還回去。

export const DIALOG_SIZES = Object.freeze(['S', 'M', 'L'])

// 視窗樣式：一般視窗（預設）與巢狀確認小框（寬最多 384、沒有頂端標題列與關閉鈕，畫法在 ui/DialogLayer.jsx）。
const DIALOG_VARIANTS = Object.freeze(['window', 'compact', 'fullscreen'])

// 呼叫開啟函式的當下，鍵盤焦點所在的元件就是預設的歸還對象。
function currentFocus() {
  const active = globalThis.document?.activeElement
  return active && active !== globalThis.document.body ? active : null
}

export function createDialogStack() {
  let stack = Object.freeze([])
  let pendingFocus = null
  let nextId = 1
  const listeners = new Set()

  function setStack(next) {
    stack = Object.freeze(next)
    for (const listener of [...listeners]) listener()
  }

  function open({ title, size = 'M', content = null, key = null, closeOnEsc = true, returnFocus = currentFocus(), variant = 'window', onRequestClose, initialFocus, closeLabel, backLabel, look, titleIcon, titleDetail, parent = returnFocus?.closest?.('[data-ppt-dialog]')?.dataset.pptDialog } = {}) {
    if (typeof title !== 'string' || !title) throw new TypeError('視窗需要標題')
    if (!DIALOG_SIZES.includes(size)) throw new TypeError(`視窗寬度只有 S、M、L 三級，收到 ${size}`)
    if (!DIALOG_VARIANTS.includes(variant)) throw new TypeError(`視窗樣式只有 window、compact、fullscreen 三種，收到 ${String(variant)}`)
    if (key !== null) {
      const existing = stack.find(entry => entry.key === key)
      if (existing) return existing.id
    }
    const id = `ppt-dialog-${nextId++}`
    setStack([...stack, Object.freeze({ id, title, size, content, key, closeOnEsc, returnFocus, variant, onRequestClose, initialFocus,
      ...(look === true ? { look } : {}), ...(titleIcon ? { titleIcon } : {}),
      ...(titleDetail ? { titleDetail } : {}),
      ...(closeLabel ? { closeLabel } : {}), ...(backLabel ? { backLabel } : {}), ...(parent ? { parent } : {}) })])
    return id
  }

  function close(id) {
    const entry = stack.find(item => item.id === id)
    if (!entry) return false
    pendingFocus = entry.returnFocus ?? null
    setStack(stack.filter(item => item.id !== id))
    return true
  }

  function closeTree(id) {
    const entry = stack.find(item => item.id === id)
    if (!entry) return false
    const removed = new Set([id])
    for (const item of stack) {
      if (removed.has(item.parent)) removed.add(item.id)
    }
    pendingFocus = entry.returnFocus ?? null
    setStack(stack.filter(item => !removed.has(item.id)))
    return true
  }

  // 使用者可請視窗先詢問。程式清理用 close 或 closeTop()，直接關閉。
  function requestClose(id, viaEscape = false) {
    const top = stack.at(-1)
    if (!top || top.id !== id) return false
    if (!top.onRequestClose) return close(id)
    top.onRequestClose(() => close(id), viaEscape)
    return true
  }

  function closeTop({ viaEscape = false } = {}) {
    const top = stack.at(-1)
    if (!top || (viaEscape && !top.closeOnEsc)) return false
    return viaEscape ? requestClose(top.id, true) : close(top.id)
  }

  return {
    open,
    close,
    closeTree,
    setTitle(id, title) {
      if (stack.some(entry => entry.id === id && entry.title !== title)) {
        setStack(stack.map(entry => entry.id === id ? Object.freeze({ ...entry, title }) : entry))
      }
    },
    clear() {
      pendingFocus = null
      if (stack.length) setStack([])
    },
    requestClose,
    closeTop,
    getStack: () => stack,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // 視窗層畫完之後取一次；取過就清空，不會重複搶焦點。
    takePendingFocus() {
      const target = pendingFocus
      pendingFocus = null
      return target
    },
  }
}

export const dialogStack = createDialogStack()

// 開一個共用視窗，回傳視窗編號。content 是任意 React 內容；returnFocus 預設是開啟當下有焦點的元件。
// variant 'compact' 開成巢狀確認小框（給 nested/ 用）；不帶時是一般視窗。
export const openDialog = options => dialogStack.open(options)
export const closeDialog = id => dialogStack.close(id)
