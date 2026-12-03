import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { openVillagerPassport } from '../passport/open-passport.js'
import AddVillagerForm from './AddVillagerForm.jsx'

// 村民卡：L 級，標題「N號 姓名」。
export function openPassport(card, opener) {
  return openVillagerPassport(card, opener, { taskId: card.taskId })
}

// 待分配區末端的「新增村民」：共用視窗預設寬度。
export function openAddVillager(opener, groups = [], initialPolicy) {
  const { db, scope, page } = appStore.getState()
  const request = { pending: false }
  const matchesPage = () => {
    const current = appStore.getState()
    return current.db === db && current.scope === scope && current.page === page
  }
  const isOpen = () => dialogStack.getStack().some(entry => entry.id === id)
  const id = openDialog({
    title: '新增村民', returnFocus: opener, initialFocus: '[name="villager-name"]',
    onRequestClose(close) { if (!request.pending) close() },
    content: createElement(AddVillagerForm, {
      db, scope, groups, initialPolicy, request, isCurrent: () => matchesPage() && isOpen(), close: () => closeDialog(id),
    }),
  })
  const stopApp = appStore.subscribe(() => { if (!matchesPage()) closeDialog(id) })
  const stopDialogs = dialogStack.subscribe(() => {
    if (isOpen()) return
    stopApp()
    stopDialogs()
  })
  return id
}
