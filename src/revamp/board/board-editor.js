import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { sameWorkspace } from '../session/login-identity.js'
import BoardEditor, { BoardDiscard } from './BoardEditor.jsx'

export function openBoardEditor({ scope, date, opener, backLabel, announcementId, originalText, removedTitle }) {
  const { db, login } = appStore.getState()
  let draftCount = 0
  let confirmation = null
  const id = openDialog({
    title: '村莊布告欄',
    size: 'M',
    key: 'board',
    returnFocus: opener, backLabel,
    content: createElement(BoardEditor, { scope, date, announcementId, originalText, removedTitle,
      reportDraftCount: count => { draftCount = count } }),
    onRequestClose(close) {
      if (draftCount === 0) {
        close()
        return
      }
      confirmation = openNestedDialog({
        title: `還有 ${draftCount} 則沒儲存`,
        content: ({ close: returnToEditor }) => createElement(BoardDiscard, {
          count: draftCount,
          returnToEditor,
          discard() {
            returnToEditor()
            close()
          },
        }),
      })
    },
  })
  if (backLabel) {
    const stopApp = appStore.subscribe(() => {
      const current = appStore.getState()
      if (current.scope !== scope || current.db !== db || !sameWorkspace(login, current.login)) dialogStack.closeTree(id)
    })
    const stopDialogs = dialogStack.subscribe(() => {
      if (dialogStack.getStack().some(entry => entry.id === id)) return
      stopApp()
      stopDialogs()
    })
  }
  return () => {
    if (confirmation !== null) closeDialog(confirmation)
    closeDialog(id)
  }
}
