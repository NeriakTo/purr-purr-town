import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { createUndoOperation } from '../ops/undo.js'
import { activePassport, writePassport } from './passport-data.js'
import { passportModel } from './passport-model.js'
import { passbookModel, passbookOutcome, ruleRepeatNotice, undoUseTarget } from './passbook-model.js'

const ready = (type, input) => ({ kind: 'ready', items: [{ type, input }] })
const changed = { kind: 'changed' }

function prepare(snapshot, { studentId, date, today }, action) {
  const model = passportModel(snapshot, studentId, date, today)
  if (!model) return changed
  if (action.type === 'points.adjust') return ready(action.type, { student_id: studentId, ...action.input })
  const book = passbookModel(snapshot, studentId, model)
  if (action.type === 'points.apply_rule') {
    const rule = book.rules.find(row => row.key.rule_id === action.rule.key.rule_id)
    if (!rule || rule.rev !== action.rule.rev) return changed
    return ready(action.type, { student_id: studentId, rule_id: rule.key.rule_id, rule_version: rule.rev })
  }
  if (action.type === 'op.undo') {
    const target = action.itemId
      ? undoUseTarget(model.used.find(row => row.key.item_id === action.itemId), book)
      : book.groups.find(row => row.root.transaction_id === action.rootId)?.returnTarget
    if (!target || target.op_id !== action.target.op_id || book.pendingUndo.has(target.op_id)) return changed
    return ready(action.type, target)
  }
  const group = book.groups.find(row => row.root.transaction_id === action.rootId)
  const allowed = action.type === 'tx.correct' ? group?.correct : group?.reverse
  if (!allowed || group.pending || group.effectiveAmount !== action.expect) return changed
  return ready(action.type, { transaction_id: action.rootId, expect_effective_amount: action.expect, ...action.input })
}

function queueAction(operation, model, book, studentId) {
  const { type, payload } = operation
  if (type === 'points.adjust' && payload.student_id === studentId) return { label: '手動調整' }
  if (type === 'points.apply_rule' && payload.student_id === studentId) {
    return { label: book.rules.find(row => row.key.rule_id === payload.rule_id)?.value.name || '快速操作' }
  }
  const group = book.groups.find(row => row.root.transaction_id === payload.transaction_id)
  if (group && type === 'tx.correct') return { label: '更正' }
  if (group && type === 'tx.reverse') return { label: '退回這筆' }
  if (type !== 'op.undo') return null
  if (book.groups.some(row => row.returnTarget?.op_id === payload.target_op_id)) return { label: '退貨' }
  const item = model.used.find(item => undoUseTarget(item, book)?.op_id === payload.target_op_id)
  return item ? { label: '復原使用', itemId: item.key.item_id, itemName: item.value.product_name } : null
}

export function usePassbook({ db, scope, studentId, date, today, model, data, book, events }) {
  const [attempts, setAttempts] = useState([])
  const [failure, setFailure] = useState(null)
  const [writing, setWriting] = useState(false)
  const [dismissedRule, dismissRule] = useState(null)
  const active = useRef(false)
  const inFlight = useRef(false)
  const requested = useRef(new Set())
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  async function submit(action) {
    if (!data || data.state.notCreated || !active.current || inFlight.current || !activePassport(db, scope)) return null
    inFlight.current = true
    setWriting(true)
    setFailure(null)
    const result = await writePassport({
      db, scope, studentId, includeLedger: true,
      single: action.type === 'op.undo' ? (db, scope, target, options) => createUndoOperation(db, scope, target, options) : undefined,
      plan: snapshot => prepare(snapshot, { studentId, date, today }, action),
    })
    inFlight.current = false
    if (!active.current || !activePassport(db, scope)) return null
    setWriting(false)
    if (result.kind === 'created') {
      setAttempts(old => [...old, { ...action, operation: result.operations[0] }])
    } else if (result.kind !== 'busy') {
      setFailure({ kind: result.kind, action })
      if (result.kind === 'changed' || result.kind === 'rule_version_changed') getSyncRuntime()?.requestRead(scope)
    }
    return result
  }

  const saved = new Map(attempts.map(attempt => [attempt.operation.op_id, attempt]))
  if (book) for (const operation of data.queue) {
    if (saved.has(operation.op_id)) continue
    const action = queueAction(operation, model, book, studentId)
    if (action) saved.set(operation.op_id, { operation, ...action })
  }
  const results = [...saved].map(([id, attempt]) => {
    const attention = data?.attention.find(row => row.op_id === id)
    const event = events[id]
    const outcome = passbookOutcome({ scope, id, event, synchronized: book?.byOp.has(id), attention })
    const repeatNotice = attempt.rule ? ruleRepeatNotice(scope, attempt.operation, event) : null
    return { ...attempt, id, outcome, attention, repeatNotice }
  })
  const recheck = results.filter(row => row.outcome !== '待送' && !book?.byOp.has(row.id)).map(row => row.id).join(' ')
  useEffect(() => {
    if (!recheck) return
    const ids = recheck.split(' ').filter(id => !requested.current.has(id))
    if (!ids.length) return
    ids.forEach(id => requested.current.add(id))
    getSyncRuntime()?.requestRead(scope)
  }, [scope, recheck])

  return { submit, results, failure, writing, dismissedRule, dismissRule, clearFailure: () => setFailure(null) }
}
