import { dialogStack } from '../app/dialog-stack.js'
import { createDeferredDialog } from '../ui/DeferredDialog.jsx'

const commentContent = createDeferredDialog(() => import('./Comments.jsx'), () => import.meta.resolve('./Comments.jsx'))

export function commentDialog({ db, scope, parent, destination }) {
  let save
  return {
    content: commentContent({ db, scope, parent, destination, registerSave: callback => { save = callback } },
      () => dialogStack.requestClose(parent())),
    onRequestClose(close) {
      if (!save) close()
      else void save().then(ok => { if (ok) close() })
    },
  }
}
