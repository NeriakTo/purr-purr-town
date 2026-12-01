import { useEffect, useRef, useState } from 'react'
import { dialogStack } from '../app/dialog-stack.js'
import { requestResult, runStorageTransaction } from '../storage/queue-storage.js'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { lookupPassportCorrectionReceipt, usePassportSettlements } from '../passport/passport-data.js'
import { LOCKED, STATUS } from '../passport/passport-model.js'
import { historyOutcome, historySummary } from './history-result.js'
import { restoreHistory } from './history-restore.js'
import { historyRowKey } from './history-data.js'
import { openLegacyEffect } from './open-legacy-effect.js'
import { answerLegacyEffect, changeHistoryStatus, HISTORY_CHANGED } from './history-write.js'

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

export function useHistoryActions(context, data, focusFallback, locateReview) {
  const events = usePassportSettlements(context.scope)
  const flight = useRef(false)
  const requestedReads = useRef(new Set())
  const shownConflict = useRef(null)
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

  function mark(card, people, status, trigger, batch = false) {
    if (people.every(person => person.status === status)) return false
    const [person] = people
    if (!batch && person.restricted && status !== 'makeup') {
      const effect = data.activeEffects.get(historyRowKey(card.id, person.id))
      if (!effect || person.blocked) return false
      const rejected = data.rejectedLinks.get(effect.effect_id)
      openLegacyEffect({
        card, person, status, trigger, fallback: () => focusFallback(card.id),
        effect: { ...effect, candidates: effect.candidates?.filter(item => !rejected?.has(item.transaction_id)) },
        onAnswer: answer => run(async () => record(
          await answerLegacyEffect(context, card, person, status, effect, answer), card, people, status, trigger)),
      })
      return true
    }
    return run(async () => record(await changeHistoryStatus(context, card, people, status), card, people, status, trigger))
  }

  function restore(trigger) {
    return run(async () => {
      if (!restorable) return false
      const change = await restoreHistory(context, result.operations, outcomes, lookupPassportCorrectionReceipt)
      if (!context.isActive()) return false
      if (change.kind === 'created' || change.kind === 'empty') {
        setError('')
        setResult({ ...result, restoreStarted: true, undoTrigger: trigger,
          dialogId: trigger.closest('[data-ppt-dialog]')?.dataset.pptDialog, undo: change.operations, abandoned: change.abandoned })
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

  useEffect(() => {
    if (!data || !context.isActive()) return
    const keys = data.readGap != null && data.activeEffects.size ? ['read:' + data.readGap] : []
    for (const record of data.attention) {
      if (['legacy_effect.resolve', 'submission.set_status'].includes(record.operation.type) &&
          record.operation.payload.task_id === result?.taskId) keys.push(record.operation.op_id)
    }
    if (keys.some(key => !requestedReads.current.has(key)) && getSyncRuntime()?.requestRead(context.scope)) {
      keys.forEach(key => requestedReads.current.add(key))
    }
  }, [context, data, result?.taskId])

  const conflict = restores.find(outcome => outcome.attention?.code === 'UNDO_CONFLICT')?.attention
  useEffect(() => {
    const current = conflict?.receipt?.current
    if (current?.reason !== 'basis_changed' || !current.last_op_id ||
        shownConflict.current === conflict.operation.op_id) return
    let active = true
    runStorageTransaction(context.db, ['readOperations'], 'readonly', tx =>
      requestResult(tx.objectStore('readOperations').get([context.scope.accountId, context.scope.classId, current.last_op_id]))
    ).then(changedBy => {
      if (!active || !context.isActive() || changedBy?.type !== 'legacy_effect.resolve' ||
          dialogStack.getStack().at(-1)?.id !== result.dialogId) return
      const currentStatus = STATUS[current.value?.status]
      if (!currentStatus) return
      shownConflict.current = conflict.operation.op_id
      const original = result.operations.find(op => op.op_id === conflict.operation.payload.target_op_id)
      openUndoBlocked({
        card: 'legacy-resolved', subject: [result.name, result.title].filter(Boolean).join(' · '),
        now: currentStatus, canRefund: false, returnFocus: focusFallback(result.taskId),
        onPath: (_path, { close }) => { close(); locateReview(result.taskId, original?.payload.student_id) },
      })
    }).catch(() => {})
    return () => { active = false }
  }, [conflict, context, focusFallback, locateReview, result])

  return { busy, result, error, outcomes, restores, cancelled, mark, restore, dismiss() { setResult(null); setError('') } }
}
