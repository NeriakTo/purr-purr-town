import { createContext, createElement } from 'react'
import { appStore, PAGES } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import Projection from '../projection/Projection.jsx'
import { openTaskVoid } from '../task-overview/open-task-void.js'
import EditTaskForm from './EditTaskForm.jsx'
import RecordCorrection from './RecordCorrection.jsx'

// card 來自 buildTodayTasks，opener 是操作入口。視窗關閉後共用視窗負責還焦點。

export function openProjection(opener) {
  const key = 'today:projection'
  const existing = dialogStack.getStack().find(entry => entry.key === key)
  if (existing) return existing.id

  const { scope } = appStore.getState()
  const id = openDialog({
    title: '投影模式', variant: 'fullscreen', key, returnFocus: opener, content: createElement(Projection),
  })
  const stopApp = appStore.subscribe(() => {
    const state = appStore.getState()
    if (state.page !== PAGES.work || state.scope !== scope || state.login?.accountId !== scope?.accountId) {
      dialogStack.closeTree(id)
    }
  })
  const stopDialogs = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    stopApp()
    stopDialogs()
  })
  return id
}

// 任務主體在目前的工作畫面就地點收。
export function openCheckin(card, opener, enter) {
  return enter?.(card, opener)
}

// 「更多」的記訂正使用 S 級視窗，關閉時焦點回到原任務卡。
export function openRecordCorrection(card, opener) {
  const { db, scope } = appStore.getState()
  const id = openDialog({ title: '標記要訂正', size: 'S', look: true, returnFocus: opener,
    content: createElement(RecordCorrection, { card, db, scope, onClose: () => closeDialog(id) }),
  })
  return id
}

// 「更多」的編輯：共用視窗預設寬度。
export function openEditTask(card, opener, { backLabel, requireWorkPage = true, originalText } = {}) {
  const { db, scope } = appStore.getState()
  let writing = false
  function beginWrite() {
    if (writing) return false
    writing = true
    return true
  }
  const finishWrite = () => { writing = false }
  function restoreFallback(moved) {
    if (!card.focusAfterEdit) return
    requestAnimationFrame(() => {
      if (!dialogStack.getStack().length && (moved || !opener.isConnected)) card.focusAfterEdit()
    })
  }
  const id = openDialog({
    title: '編輯', returnFocus: opener, initialFocus: '[data-task-edit-title]', backLabel,
    onRequestClose(close) {
      if (writing) return
      close()
      restoreFallback(false)
    },
    content: createElement(EditTaskForm, { db, scope, card, beginWrite, finishWrite, requireWorkPage, originalText, close(moved) {
      closeDialog(id)
      restoreFallback(moved)
    } }),
  })
  return id
}

// 「更多」在 S 級視窗顯示共用作廢確認。
export function openVoidTask(card, opener) {
  return openTaskVoid(card, opener)
}

export function openLastCheckinResult(card, opener, reopen) {
  return reopen?.(card, opener)
}

const item = (key, label, open) => Object.freeze({ key, label, open })

const commonItems = Object.freeze([
  item('correction', '標記要訂正', openRecordCorrection),
  item('edit', '編輯', openEditTask),
  item('void', '作廢', openVoidTask),
])

export const LastCheckinResultMenuContext = createContext(null)
export const DiscardCheckinDraftMenuContext = createContext(null)

// MoreMenu 負責定位、按鈕與鍵盤。由最近一輪的入口提供選單最後一項，僅在這張卡符合時掛載。
export const MORE_ITEMS = Object.freeze({
  map(renderItem) {
    return createElement(LastCheckinResultMenuContext.Consumer, null, reopen =>
      createElement(DiscardCheckinDraftMenuContext.Consumer, null, discard => {
        const items = [...commonItems]
        if (reopen) items.push(item('last-result', '上次點收結果',
          (card, opener) => openLastCheckinResult(card, opener, reopen)))
        if (discard) items.push(item('discard-draft', '捨棄草稿', discard))
        return items.map(renderItem)
      }))
  },
})
