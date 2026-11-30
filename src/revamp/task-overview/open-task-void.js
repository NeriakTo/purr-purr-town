import { createElement } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { TaskVoidForm } from './TaskLifecycle.jsx'
import { activeOverviewClass, findTask, readOverview } from './task-overview-data.js'
import './task-restore-intents.js'

export function openTaskVoid(card, opener, { nested = false, onRecorded = card.onVoidRecorded } = {}) {
  const { db, scope } = appStore.getState()
  const taskId = card.id ?? card.taskId
  const basis = readOverview(db, scope).then(data => findTask(data, taskId), () => null)
  let id
  const context = { db, scope, isActive: () => activeOverviewClass(db, scope) &&
    dialogStack.getStack().some(entry => entry.id === id) }
  const props = { card, basis, context, onRecorded }
  if (nested) {
    id = openNestedDialog({ title: '作廢', returnFocus: opener,
      content: ({ close }) => createElement(TaskVoidForm, { ...props, close }) })
  } else {
    id = openDialog({ title: '作廢', size: 'S', returnFocus: opener,
      content: createElement(TaskVoidForm, { ...props, close: () => closeDialog(id),
        onRecorded: record => onRecorded?.({ ...record, db, scope }),
      }) })
  }
  return id
}
