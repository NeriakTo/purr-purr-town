import { createElement } from 'react'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { readAttempts, readPinAccess } from './pin-gate.js'
import { PinChallenge } from './PinDialogs.jsx'

const PIN_TITLE = '輸入四位數 PIN'
const dialogExists = id => dialogStack.getStack().some(entry => entry.id === id)

export async function ensurePinUnlocked({ db, scope, reason, returnFocus }) {
  let access
  try {
    access = await readPinAccess(db, scope)
  } catch {
    access = { state: 'unknown' }
  }
  if (access.state === 'unset' || access.state === 'unlocked') return true
  const attempts = scope?.accountId && db ? await readAttempts(db, scope.accountId).catch(() => null) : null

  return new Promise(resolve => {
    let accepted = false
    const canEnter = access.state === 'locked' && (attempts?.lockedUntil ?? 0) <= Date.now()
    const id = openDialog({
      title: PIN_TITLE, variant: 'compact', returnFocus,
      initialFocus: canEnter ? '.ppt-pin-keypad button' : '.ppt-pin-cancel',
      content: createElement(PinChallenge, {
        db, scope, reason, access, attempts,
        isTop: () => dialogStack.getStack().at(-1)?.id === id,
        active: () => dialogExists(id),
        accept: () => { accepted = true; dialogStack.closeTree(id) },
        cancel: () => dialogStack.closeTree(id),
        parent: () => id,
      }),
    })
    const unsubscribe = dialogStack.subscribe(() => {
      if (dialogExists(id)) return
      unsubscribe()
      resolve(accepted)
    })
  })
}
