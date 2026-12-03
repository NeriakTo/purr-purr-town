import { useEffect, useRef, useState } from 'react'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { STATUS } from '../passport/passport-model.js'
import { openVillagerPassport } from '../passport/open-passport.js'
import { usePassportSettlements } from '../passport/passport-data.js'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import { legacyQuestionEffect } from '../village-history/history-data.js'
import { staleHistory } from '../village-history/history-write.js'
import { useLegacyEffectChange } from '../village-history/use-legacy-effect-change.js'
import { findTask } from './task-overview-data.js'
import {
  abandonOverviewOperations, changeOverviewStatus, estimateStatusDeduction, outcomeOf, overviewWriteMessage,
  sameVersion, undoOverviewOperations,
} from './task-overview-write.js'

const focus = node => requestAnimationFrame(() => node?.isConnected && node.focus({ preventScroll: true }))

function focusFallback(trigger, taskId, studentId) {
  const parent = trigger.closest('[data-ppt-dialog]') ??
    document.querySelector('.ppt-task-overview')?.closest('[data-ppt-dialog]')
  const article = parent?.querySelector('[data-task-overview-card="' + CSS.escape(taskId) + '"]')
  return article?.querySelector('[data-overview-student="' + CSS.escape(studentId) + '"] button:not(:disabled)') ??
    article?.querySelector('button[aria-expanded]') ??
    parent?.querySelector('.ppt-task-overview__filters button[aria-pressed="true"]')
}

export function useOverviewStatus(context, data) {
  const { scope, isActive } = context
  const events = usePassportSettlements(scope)
  const legacy = useLegacyEffectChange(context, data, events, true)
  const [batch, setBatch] = useState(null)
  const [result, setResult] = useState(null)
  const [restricted, setRestricted] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [focusSelection, setFocusSelection] = useState(null)
  const flight = useRef(false)
  const refreshedRejections = useRef(new Set())
  const shownConflicts = useRef(new Set())
  const card = findTask(data, result?.taskId)
  const outcomes = result?.operations.map(op => outcomeOf(data, events, op.op_id)) ?? []
  const restores = result?.undo?.map(op => outcomeOf(data, events, op.op_id)) ?? []
  const blocked = (card, person) => data.blocked(card, person)
  const candidates = card => card.people.filter(person => person.version && person.status === 'pending' && !blocked(card, person))

  useEffect(() => {
    const ids = data?.attention.filter(record =>
      record.code === 'STALE_STATE' && record.operation.type === 'submission.set_status' &&
      !refreshedRejections.current.has(record.operation.op_id)) ?? []
    if (ids.length && getSyncRuntime()?.requestRead(scope)) {
      for (const record of ids) refreshedRejections.current.add(record.operation.op_id)
    }
  }, [data, scope])

  useEffect(() => {
    if (!result?.undo?.length || !isActive()) return
    for (const operation of result.undo) {
      const rejection = data?.attention.find(record => record.operation.op_id === operation.op_id)
      if (!rejection || shownConflicts.current.has(operation.op_id)) continue
      shownConflicts.current.add(operation.op_id)
      const original = result.operations.find(op => op.op_id === operation.payload.target_op_id)
      const person = card?.people.find(row => row.id === original?.payload.student_id)
      if (rejection.code !== 'UNDO_CONFLICT' || !person) {
        Promise.resolve().then(() => setError('復原失敗，請再試一次。'))
        continue
      }
      openUndoBlocked({
        card: 'status-changed', subject: [person.name, card.title].join('｜'),
        now: STATUS[person.status], canRefund: false,
        onPath(_path, { close }) {
          close()
          openVillagerPassport({ studentId: person.id, title: person.seat + '號 ' + person.name }, result.restoreTrigger,
            { taskId: card.id })
        },
        returnFocus: result.restoreTrigger,
      })
      break
    }
  }, [card, data, isActive, result])

  function cancelBatch(restoreFocus = false) {
    if (restoreFocus) focus(batch?.trigger)
    setBatch(null)
  }

  function startBatch(card, trigger) {
    setRestricted(null)
    setBatch({ taskId: card.id, trigger, selected: new Map() })
  }

  function toggleSelected(person) {
    setBatch(current => {
      const selected = new Map(current.selected)
      if (selected.has(person.id)) selected.delete(person.id)
      else selected.set(person.id, person)
      return { ...current, selected }
    })
  }

  function chooseAll(card, all) {
    setBatch(current => ({ ...current, selected: new Map(
      all ? candidates(card).map(person => [person.id, current.selected.get(person.id) ?? person]) : [],
    ) }))
  }

  async function mark(target, people, status, trigger) {
    if (flight.current || legacy.busy || !isActive()) return
    const [person] = people
    if (trigger && person.status === status) return
    if (trigger && person.restricted && status !== 'makeup') {
      const parent = trigger.closest('[data-ppt-dialog]')
      legacy.ask({
        card: target, person, status, trigger,
        fallback: () => parent.isConnected ? focusFallback(trigger, target.id, person.id) : null,
        checkSource(latest, expect) {
          const current = findTask(latest, target.id)
          const row = current?.people.find(item => item.id === person.id)
          if (!row || current.voided || !sameVersion(current.version, target.version) ||
              row.status !== person.status || !sameVersion(row.version, person.version) ||
              !sameVersion(row.version, expect)) throw staleHistory()
          return { current, row }
        },
        onSubmit() {
          setResult(null)
          setError('')
          setRestricted(null)
        },
      })
      return
    }
    flight.current = true
    legacy.dismiss()
    setBusy(true)
    setError('')
    setResult(null)
    setRestricted(null)
    setFocusSelection(null)
    try {
      const change = await changeOverviewStatus(context, target, people, status)
      if (!isActive()) return
      if (change.plan.restricted.length) setRestricted({
        taskId: target.id, ids: new Set(change.plan.restricted.map(person => person.id)),
      })
      if (change.kind === 'created') {
        setResult({ taskId: target.id, title: target.title, operations: change.operations, status,
          estimates: change.plan.allowed.map(person => estimateStatusDeduction(data, person, status)),
          name: change.plan.allowed.length === 1 ? change.plan.allowed[0].name : null,
          trigger, selectionTrigger: batch?.trigger,
        })
        cancelBatch(true)
        if (!batch && trigger) requestAnimationFrame(() => {
          if (!trigger.isConnected && isActive()) {
            const panel = document.querySelector('.ppt-task-overview__scroll')
            const article = [...(panel?.querySelectorAll('[data-task-overview-card]') ?? [])]
              .find(node => node.dataset.taskOverviewCard === target.id)
            const student = people[0]
            const button = [...(article?.querySelectorAll('button[aria-label]') ?? [])]
              .find(node => node.getAttribute('aria-label')?.startsWith(student.seat + ' ' + student.name + ' '))
            const fallback = button ?? article?.querySelector('button[aria-expanded]') ??
              document.querySelector('.ppt-task-overview__filters button[aria-pressed="true"]')
            fallback?.focus({ preventScroll: true })
          }
        })
      } else if (change.kind !== 'empty' || change.plan.unavailable.length) {
        setError(overviewWriteMessage(change))
        if (change.code === 'HISTORY_STALE') getSyncRuntime()?.requestRead(scope)
      }
    } finally {
      flight.current = false
      if (isActive()) setBusy(false)
    }
  }

  async function restore(trigger) {
    if (flight.current || !result || !isActive()) return
    if (card?.voided) {
      setResult({ ...result, restoreBlocked: true })
      return
    }
    flight.current = true
    setBusy(true)
    setError('')
    try {
      const ids = result.operations.filter((_, index) => outcomes[index].kind === 'pending').map(op => op.op_id)
      const cancellation = await abandonOverviewOperations(context, ids)
      if (!cancellation || !isActive()) {
        if (isActive()) setError('復原失敗，請再試一次。')
        return
      }
      const { ids: abandoned, abandonOnly } = cancellation
      const candidates = abandonOnly ? [] : result.operations.filter((_, index) => !abandoned.includes(result.operations[index].op_id) &&
        ['committed', 'pending', 'unknown'].includes(outcomes[index].kind))
      const changed = candidates.length ? await undoOverviewOperations(context, candidates) : { kind: 'empty' }
      if (!isActive()) return
      if (changed.kind === 'created' || changed.kind === 'empty') {
        setResult({ ...result, restoreStarted: true, restoreBlocked: false, restoreTrigger: trigger,
          undo: changed.operations, abandoned, abandonOnly })
      } else setError('復原失敗，請再試一次。')
    } finally {
      flight.current = false
      if (isActive()) setBusy(false)
    }
  }

  useEffect(() => {
    if (result?.abandonOnly || !result?.abandoned?.length || flight.current || !isActive()) return
    const settled = result.operations.filter(op => result.abandoned.includes(op.op_id) &&
      outcomeOf(data, events, op.op_id).kind === 'committed')
    if (!settled.length || card?.voided) return
    flight.current = true
    void undoOverviewOperations(context, settled).then(change => {
      if (!isActive()) return
      if (change.kind === 'created' || change.kind === 'empty') setResult(current => current === result ? {
        ...current, abandoned: current.abandoned.filter(id => !settled.some(op => op.op_id === id)),
        undo: [...(current.undo ?? []), ...(change.operations ?? [])],
      } : current)
      else setError('復原失敗，請再試一次。')
    }).finally(() => { flight.current = false })
  }, [card, context, data, events, isActive, result])

  function locate() {
    setFocusSelection({ filter: 'voided', taskId: result.taskId })
  }

  return {
    batch, result, restricted, error, busy: busy || legacy.busy, outcomes, restores, card, focusSelection, legacy,
    blocked, candidates, readGap: data?.readGap != null, canAsk: (card, person) => Boolean(legacyQuestionEffect(data, card, person)),
    startBatch, cancelBatch, toggleSelected, chooseAll, mark, restore, locate,
    releaseSelection: () => setFocusSelection(null),
    dismiss() {
      focus(result?.selectionTrigger ?? result?.trigger ?? document.querySelector('.ppt-task-overview__tabs [aria-selected="true"]'))
      setResult(null)
      setError('')
      setRestricted(null)
    },
  }
}
