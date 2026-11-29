import {
  attachCheckinRoundInTransaction, getClassStateInTransaction, getDeviceSettingInTransaction, getDraftInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction, listOperationsInTransaction,
  requestResult, runStorageTransaction, serializeEntityKey, writeClassDataInTransaction,
} from '../storage/queue-storage.js'
import { STATUSES } from '../checkin/checkin-model.js'
import { makeCheckinSnapshot } from '../checkin/checkin-snapshot.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { describeTransaction, pendingTransactionChanges } from '../ops/ledger-state.js'
import { taskName } from '../today/today-model.js'
import { applyResultSettlement } from './result-evidence.js'

export const HISTORY_STORE = 'checkInHistory'
export const RESULT_STORES = [
  'localLogin', HISTORY_STORE, 'queuedOps', 'classState', 'needsAttention', 'confirmedRows', 'readOperations', 'readTransactions',
]
const keyOf = ({ accountId, classId }) => [accountId, classId]
const HISTORY_LIMIT = 30

export function checkinRoundIsFromDay(round, day) {
  return Number.isFinite(round?.createdAt) && machineDate(formatDeviceDate(new Date(round.createdAt))) === day
}

export function historyRounds(record) {
  if (!record) return []
  // 舊紀錄的班級鍵與最近寫入的一輪保留原欄位，其餘作業放在同一筆。
  const { otherRounds = [], ...latest } = record
  return [latest, ...otherRounds]
}

export async function getHistory(tx, scope) {
  return historyRounds(await requestResult(tx.objectStore(HISTORY_STORE).get(keyOf(scope))))
}

export function putHistory(tx, rounds, retainedRoundIds) {
  const excess = rounds.length - HISTORY_LIMIT
  if (excess > 0) {
    const expired = new Set(rounds.slice().reverse()
      .filter(round => !retainedRoundIds?.has(round.roundId) && round.hidden &&
        !round.outstanding?.length && !round.rows.some(awaitingAutomaticUndo))
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, excess))
    rounds = rounds.filter(round => !expired.has(round))
  }
  const [latest, ...otherRounds] = rounds
  return requestResult(tx.objectStore(HISTORY_STORE).put({ ...latest, otherRounds }))
}

function estimateDeduction(model, mark, before) {
  if (['missing', 'late'].includes(before)) return null
  if (mark === 'missing') return model.penalty?.amount ?? null
  if (mark === 'late') return model.estimatedLateDeduction ?? null
  return 0
}

export async function saveCheckinHistory(tx, scope, model, operations, { skipped, hidden = false, withSnapshot = false } = {}) {
  const people = new Map(model.people.map(person => [person.id, person]))
  const rows = operations.map(operation => {
    const { student_id: studentId, status: mark, only_if_no_proposal: automatic = false } = operation.payload
    const { seat, name, status: before } = people.get(studentId)
    return {
      opId: operation.op_id, studentId, mark, automatic, before, seat, name,
      estimatedDeduction: estimateDeduction(model, mark, before),
    }
  })
  const first = operations[0]
  const history = await getHistory(tx, scope)
  const previous = history.find(round => round.taskId === model.taskId)
  // 開下一輪時，已交給送出器的放棄意圖仍要等原筆結案。
  const outstanding = [...(previous?.outstanding ?? []),
    ...(previous?.rows ?? []).filter(awaitingAutomaticUndo).map(row => ({ ...row, taskId: previous.taskId }))]
  const next = {
    ...scope, roundId: first.op_id, batchId: first.batch_id, createdAt: first.createdAt,
    date: model.date, taskId: model.taskId, title: model.title, rows, hidden, restored: false,
    outstanding,
    ...(skipped?.length ? { skipped } : {}),
  }
  if (withSnapshot) {
    const relayPass = await getDeviceSettingInTransaction(tx, 'relay_pass')
    // null 表示這一輪在建立時已決定沿用原信封。舊資料沒有此欄位。
    next.checkinRound = makeCheckinSnapshot(next, operations, relayPass)
    await attachCheckinRoundInTransaction(tx, operations, next.checkinRound)
  }
  const previousRounds = history.filter(round => round.taskId !== model.taskId)
  const retainedRoundIds = new Set([next.roundId, ...previousRounds.filter(round => !round.hidden).map(round => round.roundId)])
  return putHistory(tx, [next, ...previousRounds
    .map(round => round.hidden ? round : { ...round, hidden: true })], retainedRoundIds)
}

export function awaitingAutomaticUndo(row) {
  return row.abandonRequested && !row.undo &&
    (!row.original || row.original.phase === 'committed' ||
      row.original.phase === 'undecided')
}

export async function observeCheckinSettlement(tx, event) {
  const history = await getHistory(tx, event)
  const targetId = event.kind === 'committed' ? event.receipt?.result?.undo?.target_op_id : null
  const matches = row => row.opId === event.op_id || row.undo?.opId === event.op_id ||
    (row.original?.phase === 'committed' && row.opId === targetId)
  const round = history.find(round => round.rows.some(matches) || round.outstanding?.some(matches))
  if (!round) return
  const rows = round.rows.map(row => matches(row) ? applyResultSettlement(row, round.taskId, event) : row)
  const outstanding = (round.outstanding ?? []).map(row =>
    matches(row) ? applyResultSettlement(row, row.taskId, event) : row).filter(awaitingAutomaticUndo)
  await putHistory(tx, history.map(item => item === round ? { ...round, rows, outstanding } : item))
}

export async function setCheckinHistoryVisibilityInTransaction(tx, scope, hidden, roundId) {
  const history = await getHistory(tx, scope)
  const round = history.find(item => roundId ? item.roundId === roundId : !item.hidden)
  if (!round || round.hidden === hidden) return false
  const next = history.map(item => item === round ? { ...item, hidden }
    : !hidden && !item.hidden ? { ...item, hidden: true } : item)
  await writeClassDataInTransaction(tx, scope, () => putHistory(tx, next))
  return true
}

export function setCheckinHistoryVisibility(db, scope, roundId, hidden) {
  return runStorageTransaction(db, ['localLogin', HISTORY_STORE], 'readwrite', tx =>
    setCheckinHistoryVisibilityInTransaction(tx, scope, hidden, roundId))
}

export function revealCheckinHistoryWithAttention(db, scope, roundId) {
  return runStorageTransaction(db, ['localLogin', HISTORY_STORE, 'needsAttention'], 'readwrite', async tx => {
    const [round] = await getHistory(tx, scope)
    if (round?.roundId !== roundId || !round.hidden) return
    const attention = await listNeedsAttentionInTransaction(tx, scope)
    const operationIds = new Set(round.rows.map(row => row.opId))
    if (attention.some(record => operationIds.has(record.op_id))) {
      await setCheckinHistoryVisibilityInTransaction(tx, scope, false, roundId)
    }
  })
}

export function reopenCheckinHistoryFromCard(db, scope, roundId, taskId) {
  return runStorageTransaction(db, ['localLogin', HISTORY_STORE, 'checkInDrafts'], 'readwrite', async tx => {
    const history = await getHistory(tx, scope)
    const round = history.find(item => item.taskId === taskId)
    if (round?.roundId !== roundId) return false
    const draft = await getDraftInTransaction(tx, scope, JSON.stringify(['teacher-checkin', taskId]))
    if (draft?.generation) return false
    if (round.hidden) await setCheckinHistoryVisibilityInTransaction(tx, scope, false, roundId)
    return true
  })
}

function queuePhase(operation, index, queue, login) {
  if (operation.status !== 'queued') return operation.status
  if (login.requiresLogin === true || operation.lastCode === 'AUTH_EXPIRED' || operation.lastCode === 'AUTH_REQUIRED') return 'login'
  if (index > 0 && ['paused', 'cancelling'].includes(queue[0].status)) return 'blocked'
  if (operation.nextAttemptAt > Date.now()) return 'retry'
  return 'queued'
}

function readEntity(tx, scope, entity, key) {
  return requestResult(tx.objectStore('confirmedRows').get([...keyOf(scope), entity, serializeEntityKey(key)]))
}

async function remainingDeduction(tx, scope, taskId, row, queue) {
  const effects = row.original?.receipt?.result?.effects_added
  if (!Array.isArray(effects)) return {}
  const deductions = effects.filter(effect =>
    ['submission.missing', 'submission.late'].includes(effect.event) && effect.subject_key === taskId)
  if (!deductions.length) return { amount: 0 }
  if (deductions.length !== 1 || !deductions[0].root_transaction_id) return {}
  const range = IDBKeyRange.bound([...keyOf(scope), row.studentId], [...keyOf(scope), row.studentId, []], false, true)
  const entries = await requestResult(tx.objectStore('readTransactions').index('byStudentTime').getAll(range))
  const root = entries.find(entry => entry.transaction_id === deductions[0].root_transaction_id &&
    entry.kind === 'rule_auto' && entry.op_id === row.opId)
  if (!root || root.chain_broken) return {}
  if (root.voided) return { amount: 0 }
  const current = describeTransaction(root, entries)
  const amount = current.reversed ? 0 : Math.max(0, -current.effectiveAmount)
  const pending = pendingTransactionChanges(queue).has(root.transaction_id)
  return { amount, transactionId: !pending && current.canReverse && amount > 0 ? root.transaction_id : null }
}

async function describeUndoEvidence(tx, scope, round, row, queue, notCreated) {
  const { undo } = row
  if (undo?.phase === 'already-undone') {
    const range = IDBKeyRange.bound(keyOf(scope), [...keyOf(scope), []], false, true)
    const entries = await requestResult(tx.objectStore('readOperations').index('byClassSequence').getAll(range))
    const refreshed = entries.some(entry => entry.type === 'op.undo' && entry.payload?.target_op_id === row.opId)
    return { ...row, undo: { ...undo, phase: refreshed ? undo.phase : 'awaiting-reread', refreshed } }
  }
  if (undo?.phase === 'inactive') {
    const [task, student] = await Promise.all([
      readEntity(tx, scope, 'task', { task_id: round.taskId }),
      readEntity(tx, scope, 'student', { student_id: row.studentId }),
    ])
    const enrollment = student?.value?.enrollment_status
    const taskVoided = task?.value?.voided === true
    const inactive = ['transferred', 'archived'].includes(enrollment)
    return { ...row, undo: { ...undo, remainingDeduction: null,
      retryable: Boolean(!task?.incomplete && task?.value?.voided === false && !student?.incomplete &&
        ['enrolled', 'home_study'].includes(enrollment)),
      reason: taskVoided ? '要復原請先恢復這份作業' : inactive ? '請先把這位學生改回在學' : undefined,
    } }
  }
  const current = undo?.receipt?.current
  let card = { basis_changed: 'status-changed', effect_already_active: 'effect-active' }[current?.reason]
  if (undo?.phase !== 'conflict') return row
  const unresolved = { ...row, undo: { ...undo, remainingDeduction: null } }
  if (undo.code !== 'UNDO_CONFLICT' || !card) return unresolved
  const [submission, student, task, deduction] = await Promise.all([
    readEntity(tx, scope, 'submission', { task_id: round.taskId, student_id: row.studentId }),
    readEntity(tx, scope, 'student', { student_id: row.studentId }),
    readEntity(tx, scope, 'task', { task_id: round.taskId }),
    remainingDeduction(tx, scope, round.taskId, row, queue),
  ])
  if (current.reason === 'basis_changed' && current.last_op_id) {
    const changedBy = await requestResult(tx.objectStore('readOperations').get([...keyOf(scope), current.last_op_id]))
    if (changedBy?.type === 'legacy_effect.resolve') card = 'legacy-resolved'
  }
  const hasNewerRow = !submission?.incomplete && submission?.rev > current.rev
  const now = STATUSES[hasNewerRow ? submission.value?.status : current.value?.status]?.[0]
  if (!now) return { ...row, undo: { ...undo, remainingDeduction: deduction.amount } }
  const who = hasNewerRow ? null : current.actor?.name
  const studentName = student?.value?.name ?? row.name
  const seat = student?.value?.seat_number ?? row.seat
  const title = task?.value ? taskName(task.value) : round.title
  const refundTransactionId = !notCreated && card !== 'legacy-resolved' && deduction.transactionId
  return { ...row, undo: { ...undo, remainingDeduction: deduction.amount,
    blocked: { card, now, who, hiddenPaths: ['change-status'], studentName, seat, title, refundTransactionId } } }
}

async function readResultContext(tx, scope, login) {
  const [queue, classState, records] = await Promise.all([
    listOperationsInTransaction(tx, scope), getClassStateInTransaction(tx, scope), listNeedsAttentionInTransaction(tx, scope),
  ])
  const byOperation = new Map(queue.map((operation, index) => [operation.op_id, { operation, index }]))
  const attention = new Map(records.map(record => [record.op_id, record]))
  return { queue, notCreated: classState.notCreated, byOperation, attention, login }
}

async function readRound(tx, scope, round, { queue, notCreated, byOperation, attention, login }) {
  const rows = await Promise.all(round.rows.map(async saved => {
    const originalPending = byOperation.get(saved.opId)
    const undoPending = byOperation.get(saved.undo?.opId)
    const originalAttention = attention.get(saved.opId)
    let row = saved
    if (!row.original && originalAttention) {
      row = applyResultSettlement(row, round.taskId, { ...originalAttention, kind: 'rejected', inAttention: true })
    }
    if (originalPending?.operation.type === 'submission.set_status' &&
        originalPending.operation.payload.task_id === round.taskId &&
        originalPending.operation.payload.student_id === row.studentId) {
      row = { ...row, original: { phase: queuePhase(originalPending.operation, originalPending.index, queue, login) } }
    } else if (!row.original) {
      const entry = await requestResult(tx.objectStore('readOperations').get([...keyOf(scope), row.opId]))
      if (entry?.type === 'submission.set_status' && entry.payload?.task_id === round.taskId &&
          entry.payload.student_id === row.studentId && Number.isInteger(entry.class_seq)) {
        row = { ...row, original: { phase: 'committed' } }
      }
    } else if (row.original.phase === 'rejected' && originalAttention === undefined && row.original.inAttention) {
      row = { ...row, original: { ...row.original, handled: true } }
    }
    if (undoPending?.operation.type === 'op.undo' &&
        undoPending.operation.payload.target_op_id === row.opId) {
      row = { ...row, undo: { ...row.undo, phase: queuePhase(undoPending.operation, undoPending.index, queue, login) } }
    }
    return describeUndoEvidence(tx, scope, round, row, queue, notCreated)
  }))
  return { round: { ...round, rows }, notCreated }
}

export async function readCheckinHistoryInTransaction(tx, scope, { taskId, roundId } = {}) {
  const login = await getLocalLoginInTransaction(tx)
  if (login?.accountId !== scope.accountId) return null
  const history = await getHistory(tx, scope)
  const round = history.find(item => (!taskId || taskId === item.taskId) && (!roundId || roundId === item.roundId))
  return round ? readRound(tx, scope, round, await readResultContext(tx, scope, login)) : null
}

export function readCheckinHistory(db, scope, selection) {
  return runStorageTransaction(db, RESULT_STORES, 'readonly', tx => readCheckinHistoryInTransaction(tx, scope, selection))
}

export function readCheckinResults(db, scope) {
  return runStorageTransaction(db, RESULT_STORES, 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== scope.accountId) return []
    const history = await getHistory(tx, scope)
    if (!history.length) return []
    const context = await readResultContext(tx, scope, login)
    return Promise.all(history.map(round => round.hidden && !round.restored ? { round, notCreated: context.notCreated }
      : readRound(tx, scope, round, context)))
  })
}

export function readRemoteCheckinResult(db, scope, snapshot) {
  return runStorageTransaction(db, RESULT_STORES, 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== scope.accountId) return null
    const { queue, notCreated, byOperation, attention } = await readResultContext(tx, scope, login)
    const { round } = snapshot
    const isUndo = operation => operation?.type === 'op.undo'
    const pending = new Map(queue.filter(isUndo).map(op => [op.payload.target_op_id, byOperation.get(op.op_id)]))
    const rejected = new Map([...attention.values()].filter(record => isUndo(record.operation))
      .sort((a, b) => a.operation.client_seq - b.operation.client_seq)
      .map(record => [record.operation.payload.target_op_id, record]))
    const rows = await Promise.all(round.rows.map(row => {
      if (row.original?.phase !== 'committed' || row.undo?.phase === 'committed') return row
      const local = pending.get(row.opId)
      if (local) return { ...row, undo: {
        opId: local.operation.op_id, phase: queuePhase(local.operation, local.index, queue, login),
        estimatedDeduction: row.original.deduction,
      } }
      const record = rejected.get(row.opId)
      if (!record) return row
      const settled = applyResultSettlement({ ...row, undo: { opId: record.op_id } }, round.taskId,
        { ...record, kind: 'rejected' })
      return describeUndoEvidence(tx, scope, round, settled, queue, notCreated)
    }))
    return { ...snapshot, round: { ...round, rows }, notCreated }
  })
}
