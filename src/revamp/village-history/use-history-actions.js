import { useRef, useState } from 'react'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { lookupPassportCorrectionReceipt, usePassportSettlements } from '../passport/passport-data.js'
import { LOCKED } from '../passport/passport-model.js'
import { historyOutcome, historySummary } from './history-result.js'
import { restoreHistory } from './history-restore.js'
import { changeHistoryStatus, HISTORY_CHANGED } from './history-write.js'

const restoreFailed = '復原失敗，請再試一次。'

export function focusHistoryControl(trigger, fallback) {
  requestAnimationFrame(() => {
    if (trigger?.isConnected && !trigger.disabled && !trigger.closest('[inert]')) {
      trigger.focus({ preventScroll: true })
    } else {
      fallback?.()?.focus({ preventScroll: true })
    }
  })
}

export function useHistoryActions(context, data) {
  const events = usePassportSettlements(context.scope)
  const flight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const outcomes = result?.operations.map(operation => historyOutcome(data, events, operation.op_id)) ?? []
  const restorable = result && historySummary(result, outcomes).restorable

  async function run(action) {
    if (flight.current || !context.isActive()) return false
    flight.current = true
    setBusy(true)
    try {
      return await action()
    } finally {
      flight.current = false
      if (context.isActive()) setBusy(false)
    }
  }

  function record(change, card, people, status, trigger) {
    if (!context.isActive()) return false
    const skipped = change.plan?.restricted.length ?? 0
    if (change.kind === 'created' || (change.kind === 'empty' && skipped)) {
      setError('')
      setResult({
        taskId: card.id, title: card.title, status, trigger,
        name: people.length === 1 ? people[0].name : null,
        operations: change.operations ?? [], estimates: change.estimates ?? [], skipped,
      })
      return true
    }
    if (change.kind === 'empty' && !change.plan.unavailable.length) return false
    setResult(null)
    setError(change.code === 'CLASS_NOT_CREATED' ? LOCKED :
      change.code === 'HISTORY_STALE' ? HISTORY_CHANGED : '有變更未送成。')
    if (change.code === 'HISTORY_STALE') getSyncRuntime()?.requestRead(context.scope)
    return false
  }

  function mark(card, people, status, trigger) {
    if (people.every(person => person.status === status)) return false
    return run(async () => record(await changeHistoryStatus(context, card, people, status), card, people, status, trigger))
  }

  function restore() {
    return run(async () => {
      if (!restorable) return false
      const change = await restoreHistory(context, result.operations, outcomes, lookupPassportCorrectionReceipt)
      if (!context.isActive()) return false
      if (change.kind === 'created' || change.kind === 'empty') {
        setError('')
        setResult({ ...result, restoreStarted: true, undo: change.operations, abandoned: change.abandoned })
        return true
      }
      setError(restoreFailed)
      return false
    })
  }

  const abandoned = new Set(result?.abandoned)
  const undoIds = new Set([
    ...(result?.undo?.map(operation => operation.op_id) ?? []),
    ...(data?.queue.filter(operation => operation.type === 'op.undo' && abandoned.has(operation.payload.target_op_id))
      .map(operation => operation.op_id) ?? []),
    ...Object.values(events).filter(event => event.type === 'op.undo' && abandoned.has(event.result?.undo?.target_op_id))
      .map(event => event.op_id),
  ])
  const restores = [...undoIds].map(id => historyOutcome(data, events, id))
  const cancelled = outcomes.filter((outcome, index) => outcome.kind === 'cancelled' &&
    abandoned.has(result.operations[index].op_id)).length

  return { busy, result, error, outcomes, restores, cancelled, mark, restore, dismiss() { setResult(null); setError('') } }
}
