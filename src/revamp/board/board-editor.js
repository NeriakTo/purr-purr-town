import { createElement } from 'react'
import { closeDialog, openDialog } from '../app/dialog-stack.js'
import { openNestedDialog } from '../nested/nested-dialog.js'
import BoardEditor, { BoardDiscard } from './BoardEditor.jsx'

export function openBoardEditor({ scope, date, opener }) {
  let draftCount = 0
  let confirmation = null
  const id = openDialog({
    title: '村莊布告欄',
    size: 'M',
    key: 'board',
    returnFocus: opener,
    content: createElement(BoardEditor, { scope, date, reportDraftCount: count => { draftCount = count } }),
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
  return () => {
    if (confirmation !== null) closeDialog(confirmation)
    closeDialog(id)
  }
}
