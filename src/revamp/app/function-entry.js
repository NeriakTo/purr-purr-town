import { createElement } from 'react'
import ClassroomGadgets from '../gadgets/ClassroomGadgets.jsx'
import { openSeating } from '../seating/open-seating.js'
import { openShop } from '../shop/open-shop.js'
import { openSquadManagement } from '../squad-management/open-squad-management.js'
import { openTaskOverview } from '../task-overview/open-task-overview.js'
import { openVillageHistory } from '../village-history/open-village-history.js'
import { openWealth } from '../wealth/open-wealth.js'
import { appStore } from './app-store.js'
import { closeDialog, openDialog } from './dialog-stack.js'
import { findFunction, openFunction as openDefaultFunction } from './functions.js'

function inClass(state, scope) {
  return state.status === 'ready' && scope !== null && state.scope?.classId === scope.classId
    && state.scope.accountId === scope.accountId && state.login?.accountId === scope.accountId
}

export function openFunction(code, options) {
  if (code === 'history') return openVillageHistory(findFunction(code), options)
  if (code === 'tasks') return openTaskOverview(findFunction(code), options)
  if (code === 'shop') return openShop(findFunction(code), options)
  if (code === 'seating') return openSeating(findFunction(code), options)
  if (code === 'squads') return openSquadManagement(options)
  if (code === 'wealth') return openWealth(options)
  if (code !== 'tools') return openDefaultFunction(code, options)
  const state = appStore.getState()
  if (!inClass(state, state.scope)) return null

  const { name, size } = findFunction(code)
  let dismissAlarm = null
  const id = openDialog({
    title: name,
    size,
    key: 'function:tools',
    returnFocus: options?.returnFocus,
    content: createElement(ClassroomGadgets, {
      watchClass() {
        function checkClass() {
          if (!inClass(appStore.getState(), state.scope)) closeDialog(id)
        }
        const unsubscribe = appStore.subscribe(checkClass)
        checkClass()
        return unsubscribe
      },
      registerDismiss(dismiss) {
        dismissAlarm = dismiss
      },
    }),
    onRequestClose(close) {
      if (dismissAlarm) dismissAlarm()
      else close()
    },
  })
  return id
}
