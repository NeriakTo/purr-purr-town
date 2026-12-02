import { createElement } from 'react'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import CommentConflict from './CommentConflict.jsx'

export function openCommentConflict({ entry, person, parent, returnFocus, retry, discard, readOnly }) {
  const id = openDialog({
    title: '需要處理', variant: 'compact', parent, returnFocus, initialFocus: 'button',
    content: createElement(CommentConflict, { entry, person, close: () => dialogStack.closeTree(id), retry, discard, readOnly }),
  })
}
