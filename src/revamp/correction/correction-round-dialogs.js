import { createElement } from 'react'
import { closeDialog, openDialog } from '../app/dialog-stack.js'
import { CANCEL_CORRECTION, correctionRoundActions, REDO_CORRECTION, SET_CORRECTION_DUE } from '../ops/correction.definitions.js'
import { CorrectionRoundDestination, RoundForm } from './CorrectionRoundForm.jsx'

export const actionNames = { ...correctionRoundActions, [CANCEL_CORRECTION]: '取消這一輪' }
export const actionOrder = [REDO_CORRECTION, CANCEL_CORRECTION, SET_CORRECTION_DUE]
const confirmCancel = '退回這一輪已扣的分？'
export function openCorrectionRoundForm({ entry, title, action, db, scope, opener, focusRound }) {
  const tracking = opener?.closest('.ppt-correction-tracking')
  const restore = (changed = false) => {
    requestAnimationFrame(() => {
      const heading = focusRound?.()
      if (heading && !heading.closest('[inert]') && (changed || !opener?.isConnected || opener.disabled)) {
        heading.focus()
        return
      }
      if (opener?.isConnected && !opener.disabled) return
      const result = tracking?.querySelector('.ppt-correction-result') ?? tracking?.querySelector('h3')
      result?.focus()
    })
  }
  const id = openDialog({
    variant: action === CANCEL_CORRECTION ? 'compact' : 'window', size: 'S',
    title: action === CANCEL_CORRECTION ? confirmCancel : actionNames[action],
    returnFocus: opener, initialFocus: action === CANCEL_CORRECTION ? '[data-correction-cancel]' : '[data-correction-date]',
    onRequestClose: close => { close(); restore() },
    content: createElement(RoundForm, { entry, title, action, db, scope, close: changed => {
      closeDialog(id)
      if (changed) restore(true)
    }}),
  })
  return id
}

export function showCorrectionRound({ entry, title, opener }) {
  return openDialog({
    title: '訂正追蹤', size: 'S', returnFocus: opener, initialFocus: '[data-round-destination]',
    content: createElement(CorrectionRoundDestination, { entry, title }),
  })
}
