import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { ensurePinUnlocked } from '../pin/ensure-pin.js'
import { sameLogin, sameWorkspace } from '../session/login-identity.js'
import { createDeferredDialog } from '../ui/DeferredDialog.jsx'

const passportContent = createDeferredDialog(() => import('./Passport.jsx'), () => import.meta.resolve('./Passport.jsx'))

export function openVillagerPassport(student, opener, options = {}) {
  if (options.tab !== 'edit') return openPassport(student, opener, options)
  const { scope, db, login } = appStore.getState()
  if (!scope || !db || !login) return null
  return ensurePinUnlocked({ db, scope: { ...scope, teacherName: login.teacherName },
    reason: '編輯資料', returnFocus: opener }).then(allowed => {
    const current = appStore.getState()
    if (!allowed || !opener?.isConnected || current.db !== db || current.scope !== scope ||
      !sameLogin(current.login, login)) return null
    return openPassport(student, opener, options)
  })
}

function openPassport({ studentId, title }, opener, options) {
  const { scope, db, login } = appStore.getState()
  const key = JSON.stringify(['villager-passport', scope?.accountId, scope?.classId, studentId])
  const currentDialog = dialogStack.getStack().find(entry => entry.key === key)
  if (currentDialog) return currentDialog.id
  let requestClose = close => close()
  const children = new Set()
  const id = openDialog({
    title, size: 'L', key, look: true, titleDetail: createElement('span', { className: 'ppt-passport-subtitle' }, '村民護照'),
    returnFocus: opener, backLabel: options.backLabel, onRequestClose: (close, viaEscape) => requestClose(close, viaEscape),
    content: passportContent({
      scope, db, studentId, transactionId: options.transactionId, taskId: options.taskId, correctionId: options.correctionId,
      originalText: options.originalText, itemId: options.itemId, initialTab: options.tab, editField: options.field,
      bindClose: handler => { requestClose = handler },
      trackChild: id => children.add(id),
      ...(import.meta.env.MODE === 'test' ? { supplement: options.supplement } : {}),
    }, () => dialogStack.requestClose(id)),
  })
  const exists = () => dialogStack.getStack().some(entry => entry.id === id)
  const stopApp = appStore.subscribe(() => {
    const current = appStore.getState()
    if (current.scope === scope && current.db === db && (!login || sameWorkspace(login, current.login))) return
    for (const child of children) closeDialog(child)
    closeDialog(id)
  })
  const stopDialogs = dialogStack.subscribe(() => {
    if (exists()) return
    stopApp()
    stopDialogs()
    for (const child of children) closeDialog(child)
  })
  return id
}
