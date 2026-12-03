import { applyReadRowsInTransaction, applyReceiptInTransaction, listConfirmedRowsByEntityInTransaction } from '../../data/confirmed-data.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'
import { observeSettlement } from '../../sender/sender-storage.js'
import { sameWorkspace, withScopeLogin } from '../../session/login-identity.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, removeOperationInTransaction, requestResult,
  runStorageTransaction, saveClassStateInTransaction,
} from '../../storage/queue-storage.js'
import { buildDemoLogin, DEMO_SCOPE, studentIdOf } from './demo-class.js'

const taskId = 'legacy-effect-demo-work'
const rootId = 'legacy-effect-demo-deduction'
const students = [studentIdOf(1), studentIdOf(2)]
const effectIdOf = index => 'legacy-effect-demo-' + index
const deductEvent = status => ['late', 'missing'].includes(status) ? 'submission.' + status : null
export const demoLegacyStores = ['derivedState', 'readOperations', 'readTransactions']

function day(now, offset) {
  const date = new Date(now)
  date.setDate(date.getDate() + offset)
  return machineDate(formatDeviceDate(date))
}

async function put(tx, store, scope, row) {
  await requestResult(tx.objectStore(store).put({ ...row, accountId: scope.accountId, classId: scope.classId }))
}

export function seedDemoLegacyEffect(db, now) {
  return runStorageTransaction(db, ['localLogin', 'classState', 'confirmedRows', ...demoLegacyStores], 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== DEMO_SCOPE.accountId || login.token !== buildDemoLogin(now).token) return
    const state = await getClassStateInTransaction(tx, DEMO_SCOPE)
    if (state.legacyEffectDemoSeeded || state.clearedLocally) return
    const scope = withScopeLogin({ ...DEMO_SCOPE, clearGeneration: state.clearGeneration }, login)
    const seq = state.seenSeq
    const date = day(now, -2)
    const time = date + 'T04:00:00.000Z'
    const task = { entity: 'task', key: { task_id: taskId }, rev: 1,
      value: { title: '測試舊扣分作業', task_type: '作業', published_on: day(now, -4), due_on: date, voided: false } }
    const submissions = students.map(student_id => ({
      entity: 'submission', key: { task_id: taskId, student_id }, rev: 1, basis_rev: 1,
      value: { status: 'missing', assignment_active: true },
    }))
    const account = (await listConfirmedRowsByEntityInTransaction(tx, scope, 'account'))
      .find(row => row.key.student_id === students[0])
    const balance = account && { ...account, rev: account.rev + 1,
      value: { ...account.value, balance: account.value.balance - 7 } }
    await applyReadRowsInTransaction(tx, scope, [task, ...submissions, ...(balance ? [balance] : [])])
    await put(tx, 'readOperations', scope, { op_id: taskId, type: 'task.create', class_seq: seq,
      actor_kind: 'teacher', committed_at: time, payload: { task_id: taskId, assignee_ids: students } })
    await put(tx, 'readTransactions', scope, {
      transaction_id: rootId, student_id: students[0], class_seq: seq, kind: 'legacy_general', origin: 'migration',
      root_transaction_id: null, reason: '作業缺交', amount: -7, effective_at: time, occurred_at: time,
    })
    const derived = await requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId]))
    const effects = students.map((student_id, index) => ({
      effect_id: effectIdOf(index), task_id: taskId, student_id, status: 'legacy_unresolved',
      candidates: index ? [] : [{ transaction_id: rootId, reason: '作業缺交', effective_amount: -7,
        effective_at: time, default_listed: true, suggested: true }],
    }))
    await put(tx, 'derivedState', scope, { payroll: [], agent_batches: [], ...derived, class_seq: seq,
      legacy_effects: [...(derived?.legacy_effects ?? []), ...effects] })
    await saveClassStateInTransaction(tx, scope, { legacyEffectDemoSeeded: true, readSyncedSeq: seq })
  })
}

function accepts(operation, row) {
  if (!row) return false
  const { expect } = operation
  return expect?.after_op ? expect.after_op === row.last_op_id : expect?.rev === row.rev
}

function revision(row, value, opId) {
  return { entity: row.entity, key: row.key, prev_value: row.value, prev_rev: row.rev, rev: row.rev + 1, value,
    ...(row.entity === 'submission' && { basis_rev: row.rev + 1, prev_basis_rev: row.basis_rev ?? row.rev }),
    last_op_id: opId }
}

async function reverseLegacyDeduction(tx, scope, op, effect, time, seq) {
  if (effect?.status !== 'active' || op.payload.status === 'makeup' || effect.event === deductEvent(op.payload.status)) return
  const root = await requestResult(tx.objectStore('readTransactions').get([scope.accountId, scope.classId, effect.root_transaction_id]))
  const accounts = await listConfirmedRowsByEntityInTransaction(tx, scope, 'account')
  const account = accounts.find(row => row.key.student_id === effect.student_id)
  if (!root || !account) return
  const transactionId = op.op_id + '-refund'
  await put(tx, 'readTransactions', scope, {
    transaction_id: transactionId, student_id: effect.student_id, class_seq: seq, kind: 'reversal',
    op_id: op.op_id, root_transaction_id: root.transaction_id, reason: root.reason,
    amount: -root.amount, effective_at: time, occurred_at: time,
  })
  return {
    transactionId, account: revision(account, { ...account.value, balance: account.value.balance - root.amount }, op.op_id),
    reversed: { event: effect.event, subject_kind: 'task', subject_key: taskId,
      root_transaction_id: root.transaction_id, effective_amount: root.amount },
  }
}

export async function settleDemoLegacyEffect(tx, scope, operations) {
  if (scope.classId !== DEMO_SCOPE.classId || scope.accountId !== DEMO_SCOPE.accountId || !scope.login) return false
  const [login, state] = await Promise.all([getLocalLoginInTransaction(tx), getClassStateInTransaction(tx, scope)])
  if (login?.token !== buildDemoLogin(Date.now()).token || !sameWorkspace(scope.login, login) ||
      !state.legacyEffectDemoSeeded || state.clearedLocally || (state.clearGeneration ?? 0) !== (scope.clearGeneration ?? 0)) return false
  const derived = await requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId]))
  if (!derived?.legacy_effects) return false
  const submissions = (await listConfirmedRowsByEntityInTransaction(tx, scope, 'submission'))
    .filter(row => row.key.task_id === taskId)
  const rows = new Map(submissions.map(row => [row.key.student_id, row]))
  const effects = new Map(derived.legacy_effects.map(effect => [effect.effect_id, effect]))
  const initialSeq = Math.max(state.appliedSeq, state.seenSeq)
  let seq = initialSeq
  for (const op of operations) {
    if (op.status !== 'queued' || (op.clearGeneration ?? 0) !== (scope.clearGeneration ?? 0)) continue
    const resolve = op.type === 'legacy_effect.resolve'
    const { effect_id, student_id, status, task_id, resolution, transaction_id, event } = op.payload
    const index = resolve ? (effects.get(effect_id)?.task_id === taskId ? students.indexOf(effects.get(effect_id).student_id) : -1)
      : (op.type === 'submission.set_status' && task_id === taskId ? students.indexOf(student_id) : -1)
    if (index < 0) continue
    const student = students[index]
    const previous = rows.get(student)
    const effect = effects.get(effectIdOf(index))
    if (!accepts(op, previous) || (resolve ? effect.status !== 'legacy_unresolved'
      : effect.status === 'legacy_unresolved' && status !== 'makeup')) continue
    if (resolve && resolution === 'link' && (index !== 0 || transaction_id !== rootId)) continue
    const time = new Date().toISOString()
    const change = revision(previous, resolve ? previous.value : { ...previous.value, status }, op.op_id)
    const changes = [change]
    const refund = resolve ? undefined : await reverseLegacyDeduction(tx, scope, op, effect, time, seq + 1)
    if (refund) {
      changes.push(refund.account)
      effects.set(effect.effect_id, { ...effect, status: 'reversed' })
    }
    if (resolve) {
      effects.set(effect.effect_id, { ...effect, status: resolution === 'link' ? 'active' : 'dismissed', candidates: [],
        root_transaction_id: transaction_id ?? null, event: event ?? deductEvent(previous.value.status) })
    }
    const receipt = { op_id: op.op_id, type: op.type, status: 'committed', code: 'OK',
      class_seq: ++seq, committed_at: time, changes, warnings: refund ? [{ code: 'LEGACY_DAY_NO_DAILY_QUEST' }] : [],
      result: { noop: false, transactions: refund ? [refund.transactionId] : [],
        effects_added: [], effects_reversed: refund ? [refund.reversed] : [] } }
    await applyReceiptInTransaction(tx, scope, receipt)
    await put(tx, 'readOperations', scope, { op_id: op.op_id, type: op.type, payload: op.payload, class_seq: seq,
      actor_kind: 'teacher', committed_at: time, client_time: op.client_time, receipt })
    await removeOperationInTransaction(tx, scope, op.op_id)
    await observeSettlement(tx, scope, op.op_id, 'committed', 'OK', receipt, false)
    rows.set(student, change)
  }
  if (seq === initialSeq) return false
  await put(tx, 'derivedState', scope, { ...derived, class_seq: seq, legacy_effects: [...effects.values()] })
  await saveClassStateInTransaction(tx, scope, { readSyncedSeq: seq })
  return true
}
