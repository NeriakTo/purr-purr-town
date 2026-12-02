import { useEffect, useRef, useState } from 'react'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { usePassportSettlements } from '../passport/passport-data.js'
import { findTask, readOverview } from './task-overview-data.js'
import {
  abandonOverviewOperations, enqueueOverview, outcomeOf, overviewWriteMessage, requireVersion, sameVersion,
} from './task-overview-write.js'

export function useTaskLifecycle(context, data, initial = null) {
  const { db, scope, isActive } = context
  const events = usePassportSettlements(scope)
  const [result, setResult] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const flight = useRef(false)
  const status = result ? outcomeOf(data, events, result.operation.op_id) : null
  const task = findTask(data, result?.card.id)
  const restoreStatus = result?.restoration ? outcomeOf(data, events, result.restoration.op_id) :
    result?.abandoning && task && !task.voided ? { kind: task.queued ? 'pending' : 'committed' } : null

  async function restoreConfirmed(card) {
    return enqueueOverview(context, [{ type: 'task.restore', input: { task_id: card.id } }],
      (latest, [operation]) => requireVersion(findTask(latest, card.id), card, operation, true))
  }

  async function restore(card, fromResult = false) {
    if (flight.current || !isActive()) return
    flight.current = true
    setBusy(true)
    setError('')
    try {
      const snapshot = await readOverview(db, scope)
      if (!isActive()) return
      const current = findTask(snapshot, card.id)
      const pending = snapshot?.queue.find(op => op.op_id === current?.version?.after_op &&
        op.type === 'task.void')
      const original = fromResult && result?.operation
      const expected = original || pending
      if (expected?.type === 'task.void' && snapshot?.queue.some(op => op.op_id === expected.op_id)) {
        const changed = await abandonOverviewOperations(context, [expected.op_id], true)
        if (!isActive()) return
        if (changed?.ids.length) {
          setResult(previous => previous?.operation.op_id === expected.op_id
            ? { ...previous, abandoning: true }
            : { card, operation: expected, reverse: expected.payload.reverse_effects, abandoning: true })
          return
        }
        if (!changed) {
          setError('復原失敗，請再試一次。')
          return
        }
      }
      const latest = expected ? await readOverview(db, scope) : snapshot
      const target = findTask(latest, card.id)
      if (!isActive()) return
      if (!target?.voided || !target.version) {
        if (!expected) setError('資料已變更，請重新確認。')
        return
      }
      if (target.version.after_op || (expected ? target.lastOpId !== expected.op_id : !sameVersion(card.version, target.version))) {
        setError('資料已變更，請重新確認。')
        return
      }
      const answer = await restoreConfirmed(target)
      if (!isActive()) return
      if (answer.kind === 'created') {
        setResult(previous => fromResult && previous?.card.id === card.id
          ? { ...previous, restoration: answer.operations[0] } : previous)
      } else setError(overviewWriteMessage(answer))
    } catch {
      if (isActive()) setError('復原失敗，請再試一次。')
    } finally {
      flight.current = false
      if (isActive()) setBusy(false)
    }
  }

  useEffect(() => {
    if (status?.kind === 'rejected' && status.attention?.code === 'STALE_STATE') getSyncRuntime()?.requestRead(scope)
  }, [scope, status?.attention, status?.kind])

  return {
    result, error, status, restoreStatus, busy, restore,
    recorded(record) { setError(''); setResult(record) },
    dismiss() { setResult(null); setError('') },
  }
}
