import { createElement } from 'react'
import { dialogStack } from '../app/dialog-stack.js'
import { openNestedDialog } from '../nested/nested-dialog.js'
import LegacyEffectQuestion from './LegacyEffectQuestion.jsx'

export function openLegacyEffect({ card, person, status, effect, scope, trigger, fallback, onAnswer }) {
  const parent = trigger.closest('[data-ppt-dialog]')?.dataset.pptDialog
  const id = openNestedDialog({
    title: '這是舊版留下的紀錄', returnFocus: trigger,
    content: ({ close }) => createElement(LegacyEffectQuestion, { card, person, status, effect, scope, close, onAnswer }),
  })
  const stop = dialogStack.subscribe(() => {
    if (dialogStack.getStack().some(entry => entry.id === id)) return
    stop()
    requestAnimationFrame(() => {
      if (dialogStack.getStack().at(-1)?.id === parent && (!trigger.isConnected || trigger.disabled)) {
        fallback()?.focus({ preventScroll: true })
      }
    })
  })
  return id
}
