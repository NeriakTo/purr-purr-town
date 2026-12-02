import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useEffect, useId, useRef, useState } from 'react'
import { useAppState } from '../app/use-app.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { activeOverviewClass, findTask, useOverview } from './task-overview-data.js'
import { enqueueOverview, overviewWriteMessage, requireVersion } from './task-overview-write.js'
import { useTaskLifecycle } from './use-task-lifecycle.js'
import './task-overview.css'

export function TaskVoidForm({ card, basis, context, onRecorded, close }) {
  const reason = useClassWritePolicy(context.scope)?.reason
  const name = useId()
  const [target, setTarget] = useState(undefined)
  const [choice, setChoice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const flight = useRef(false)
  const { dataVersion } = useAppState()
  useEffect(() => {
    let active = true
    basis.then(value => { if (active) setTarget(value || null) })
    return () => { active = false }
  }, [basis])
  useEffect(() => {
    if (context.scope && !context.isActive()) close()
  }, [context, close, dataVersion])

  async function submit() {
    if (reason || flight.current || choice === null || !target?.version || !context.isActive()) return
    flight.current = true
    setBusy(true)
    try {
      const result = await enqueueOverview(context, [{
        type: 'task.void', input: { task_id: target.id, reverse_effects: choice },
      }], (latest, [operation]) => requireVersion(findTask(latest, target.id), target, operation, false))
      if (!context.isActive()) return
      if (result.kind === 'created') {
        onRecorded?.({ card: target, operation: result.operations[0], reverse: choice })
        close()
      } else setMessage(overviewWriteMessage(result))
    } finally {
      flight.current = false
      if (context.isActive()) setBusy(false)
    }
  }

  return <div className="ppt-task-overview-void">
    <strong>{target?.title ?? card.title}</strong>
    <div className="ppt-task-overview-void__choices">
      {[[true, '照原金額退回'], [false, '不退']].map(([value, label]) => <label key={label}>
        <input type="radio" name={name} checked={choice === value}
          disabled={busy || Boolean(reason)} onChange={() => setChoice(value)} />
        <span>{label}</span>
      </label>)}
    </div>
    {(reason || message || target === null) && <p role="alert">{reason || message || '暫時讀不到任務。'}</p>}
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={Boolean(reason) || busy || choice === null || !target?.version || target.voided}
        onClick={() => void submit()}>作廢</NestedButton>
    </NestedActions>
  </div>
}

export function TaskLifecycleResult({ lifecycle }) {
  const reason = useClassWritePolicy()?.reason
  const { result, error, status, restoreStatus, busy, restore, dismiss } = lifecycle
  const cancelled = status?.kind === 'cancelled' || restoreStatus?.kind === 'committed'
  if (!result || cancelled) return error ? <p role="alert">{error}</p> : null
  const committed = status.kind === 'committed'
  const rejected = status.kind === 'rejected'
  const unresolved = committed ? status.receipt?.result?.unresolved_legacy_effects?.length ?? 0 :
    result.reverse ? result.card.legacyCount : 0
  const label = committed ? '已作廢' : '作廢待送'
  const amount = committed ? status.amount : null
  return <div className="ppt-task-overview__result" role="status">
    <div>
      <b>{result.card.title}</b>
      {!rejected && <div>{label}{amount > 0 && '，退回 ' + amount + ' 分'}</div>}
      {unresolved > 0 && <small>{unresolved} 筆舊紀錄的扣分還沒裁決，{committed ? '這次沒有退' : '預計不會退'}</small>}
      {(error || rejected || restoreStatus?.kind === 'rejected') && <div role="alert">{error || '有變更未送成。'}</div>}
    </div>
    {reason && <p>{reason}</p>}
    {!rejected && <NestedButton disabled={Boolean(reason && status.kind !== 'pending') || busy || result.abandoning || restoreStatus?.kind === 'pending'}
      onClick={() => void restore(result.card, true)}>恢復</NestedButton>}
    <NestedButton onClick={dismiss}>關掉</NestedButton>
  </div>
}

export function TodayTaskLifecycleResult({ record, dismiss }) {
  const { db, scope } = record
  const { scope: currentScope } = useAppState()
  const context = { db, scope, isActive: () => activeOverviewClass(db, scope) }
  const data = useOverview(currentScope === scope ? db : null, scope)
  const lifecycle = useTaskLifecycle(context, data, record)
  useEffect(() => {
    if (currentScope !== scope) Promise.resolve().then(dismiss)
  }, [currentScope, dismiss, scope])
  return currentScope === scope
    ? <TaskLifecycleResult lifecycle={{ ...lifecycle, dismiss }} /> : null
}
