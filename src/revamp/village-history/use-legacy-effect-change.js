import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dialogStack } from '../app/dialog-stack.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { classWriteMessages } from '../data/class-write-policy.js'
import { lookupPassportCorrectionReceipt } from '../passport/passport-data.js'
import { legacyQuestionEffect } from './history-data.js'
import { historyOutcome, historySummary } from './history-result.js'
import { restoreHistory } from './history-restore.js'
import { enqueueLegacyEffectChange, HISTORY_CHANGED } from './history-write.js'
import { openLegacyEffect } from './open-legacy-effect.js'

export function useLegacyEffectChange(context, data, events, allowRestore = false) {
  const { scope, isActive } = context
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const flight = useRef(false)
  const requested = useRef(new Set())
  const outcomes = result?.operations.map(operation => historyOutcome(data, events, operation.op_id)) ?? []
  const restores = result?.undo?.map(operation => historyOutcome(data, events, operation.op_id)) ?? []

  useLayoutEffect(() => {
    if (!result) return
    const frame = requestAnimationFrame(() => {
      if (!isActive() || dialogStack.getStack().at(-1)?.id !== result.parentId) return
      const { trigger, fallback } = result
      const focused = document.activeElement
      if ((focused === document.body || focused === trigger || focused?.matches(':disabled') ||
          focused?.dataset.pptDialog === result.parentId) &&
          (!trigger.isConnected || trigger.disabled)) {
        fallback()?.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [data, isActive, result])

  useEffect(() => {
    if (!data || !isActive()) return
    const keys = []
    if (data.readGap != null && (data.activeEffects.size || data.pendingRows.size)) keys.push('read:' + data.readGap)
    for (const op of result?.operations ?? []) {
      if (data.attention.some(record => record.operation.op_id === op.op_id)) keys.push(op.op_id)
    }
    if (keys.some(key => !requested.current.has(key)) && getSyncRuntime()?.requestRead(scope)) {
      keys.forEach(key => requested.current.add(key))
    }
  }, [data, isActive, result, scope])

  function dismiss() {
    setError('')
    setResult(null)
  }

  async function run(action) {
    if (flight.current || !isActive()) return
    flight.current = true
    setBusy(true)
    try {
      await action()
    } finally {
      flight.current = false
      if (isActive()) setBusy(false)
    }
  }

  function ask({ card, person, status, trigger, fallback, checkSource, onSubmit }) {
    if (flight.current || !isActive() || status === person.status) return
    const effect = legacyQuestionEffect(data, card, person)
    if (!effect) return
    const parentId = trigger.closest('[data-ppt-dialog]')?.dataset.pptDialog
    return openLegacyEffect({
      card, person, status, effect, scope, trigger, fallback,
      onAnswer: answer => run(async () => {
        onSubmit?.()
        dismiss()
        const change = await enqueueLegacyEffectChange(context, card, person, status, effect, answer, checkSource)
        if (!isActive()) return
        if (change.kind === 'created') {
          setResult({ taskId: card.id, title: card.title, name: person.name, status, trigger, fallback, parentId,
            operations: change.operations, estimates: change.estimates })
        } else {
          const changed = ['HISTORY_STALE', 'OVERVIEW_STALE', 'STALE_CLASS', 'STALE_LOGIN'].includes(change.code)
          setError(classWriteMessages[change.code] ?? (changed ? HISTORY_CHANGED : '有變更未送成。'))
          if (changed) {
            getSyncRuntime()?.requestRead(scope)
          }
        }
      }),
    })
  }

  const restore = allowRestore ? () => run(async () => {
    if (!result || !historySummary(result, outcomes).restorable) return
    const change = await restoreHistory(context, result.operations, outcomes, lookupPassportCorrectionReceipt)
    if (!isActive()) return
    if (change.kind === 'created' || change.kind === 'empty') {
      setResult({ ...result, restoreStarted: true, undo: change.operations })
    } else setError('復原失敗，請再試一次。')
  }) : undefined

  function closeResult() {
    const { trigger, fallback } = result
    const target = trigger.isConnected && !trigger.disabled ? trigger : fallback()
    target?.focus({ preventScroll: true })
    dismiss()
  }

  return { result, error, busy, outcomes, restores, cancelled: 0, ask, dismiss, closeResult, restore }
}
