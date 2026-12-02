import { createElement } from 'react'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import CommentImport from './CommentImport.jsx'

export function openCommentImport({ file, db, scope, parent, active, returnFocus, refresh }) {
  const id = openDialog({
    title: '匯入學校檔', size: 'L', parent: parent(), returnFocus, initialFocus: '.ppt-dialog__close',
    content: createElement(CommentImport, {
      file, db, scope, refresh,
      active: () => active() && dialogStack.getStack().some(entry => entry.id === id),
      close: () => dialogStack.closeTree(id),
    }),
  })
}
