import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { listOperationsInTransaction, resolveExpectInTransaction } from '../storage/queue-storage.js'
import { pendingUndos } from './ledger-state.js'
import { InvalidOperationInput, newEntityId, requireCalendarDay, requireId, requireText } from './validation.js'

export const CORRECTION_ENTITY = 'correction'
export const isOpenCorrection = status => status === 'required' || status === 'returned'
export const REDO_CORRECTION = 'correction.redo'
export const SET_CORRECTION_DUE = 'correction.set_due'
export const CANCEL_CORRECTION = 'correction.cancel'
export const correctionRoundActions = {
  [REDO_CORRECTION]: '退回重訂',
  [SET_CORRECTION_DUE]: '改期限',
}

const sameAssignment = (a, b) => a?.task_id === b.task_id && a?.student_id === b.student_id
const correctionTarget = correction_id => ({ entity: CORRECTION_ENTITY, key: { correction_id } })
const enrolled = status => ['enrolled', 'home_study'].includes(status)

export function pendingRedoRounds(queue, operations) {
  const undos = pendingUndos(queue)
  const rounds = new Map()
  for (const op of operations) {
    if (op.type !== REDO_CORRECTION || !undos.has(op.op_id)) continue
    rounds.set(op.payload.correction_id, undos.get(op.op_id))
    rounds.set(op.payload.next_correction_id, undos.get(op.op_id))
  }
  return rounds
}

export function relatedCorrectionRounds(rows, value) {
  return rows.filter(row => row.entity === CORRECTION_ENTITY && sameAssignment(row.value, value))
}

export function correctionRoundNumber(row, rows) {
  if (row.value.round != null) return row.value.round
  return Math.max(0, ...relatedCorrectionRounds(rows, row.value).map(entry => entry.value.round ?? 0)) + 1
}

export function canRedoCorrection(row, related) {
  if (row.value.status === 'returned') return true
  return row.value.status === 'confirmed' && !related.some(other => other !== row && (
    isOpenCorrection(other.value.status) ||
    other.value.round > row.value.round && other.value.status !== 'cancelled'
  ))
}

export function blocksNewCorrection(row) {
  return isOpenCorrection(row.value?.status) ||
    (['confirmed', 'cancelled'].includes(row.value?.status) && row.pendingOperations?.length > 0)
}

function describeCorrection({ payload }) {
  const target = correctionTarget(payload.correction_id)
  return { expectTarget: target, targets: [target], subject: target }
}

function describeRedo(operation) {
  const original = describeCorrection(operation)
  return { ...original, targets: [...original.targets, correctionTarget(operation.payload.next_correction_id)] }
}

function prepareRequire({ correction_id, task_id, student_id, due_on = null, note = null }, { randomUUID }) {
  const id = newEntityId(correction_id === undefined ? randomUUID : () => correction_id, 'correction_id')
  requireId(task_id, 'task_id')
  requireId(student_id, 'student_id')
  if (due_on !== null) requireCalendarDay(due_on, 'due_on')
  if (note !== null) requireText(note, 'note', 0, 100)
  return { payload: { correction_id: id, task_id, student_id, due_on, note } }
}

function prepareConfirm({ correction_id }) {
  requireId(correction_id, 'correction_id')
  return { payload: { correction_id }, expect: 'auto' }
}

function prepareCancel({ correction_id, reverse_effects }) {
  requireId(correction_id, 'correction_id')
  if (typeof reverse_effects !== 'boolean') {
    throw new InvalidOperationInput('reverse_effects', '須選擇是否退分')
  }
  return { payload: { correction_id, reverse_effects }, expect: 'auto' }
}

function prepareRedo({ correction_id, next_correction_id, next_due_on = null }, { randomUUID }) {
  requireId(correction_id, 'correction_id')
  const id = newEntityId(next_correction_id === undefined ? randomUUID : () => next_correction_id, 'next_correction_id')
  if (next_due_on !== null) requireCalendarDay(next_due_on, 'due_on')
  return { payload: { correction_id, next_correction_id: id, next_due_on }, expect: 'auto' }
}

function prepareDue({ correction_id, due_on }) {
  requireId(correction_id, 'correction_id')
  if (due_on !== null) requireCalendarDay(due_on, 'due_on')
  return { payload: { correction_id, due_on }, expect: 'auto' }
}

function projectRequire({ payload }) {
  const { correction_id, ...fields } = payload
  return [{ entity: CORRECTION_ENTITY, key: { correction_id }, value: { ...fields, status: 'required' } }]
}

const projectStatus = status => ({ payload: { correction_id } }, readValue) => {
  const key = { correction_id }
  if (!readValue(CORRECTION_ENTITY, key)) return []
  return [{ entity: CORRECTION_ENTITY, key, value: { status } }]
}

function projectRedo({ payload: { correction_id, next_correction_id, next_due_on } }, readValue) {
  const original = correctionTarget(correction_id)
  const value = readValue(original.entity, original.key)
  if (!value) return []
  return [
    { ...original, value: { status: 'redo' } },
    { ...correctionTarget(next_correction_id), value: {
      task_id: value.task_id, student_id: value.student_id, status: 'required',
      due_on: next_due_on, note: null, overdue_on: null,
    } },
  ]
}

function projectDue({ payload: { correction_id, due_on } }, readValue) {
  const target = correctionTarget(correction_id)
  return readValue(target.entity, target.key) ? [{ ...target, value: { due_on } }] : []
}

const correctionProjectors = {
  'correction.require': projectRequire,
  'correction.confirm': projectStatus('confirmed'),
  'correction.cancel': projectStatus('cancelled'),
  [REDO_CORRECTION]: projectRedo,
  [SET_CORRECTION_DUE]: projectDue,
}

async function correctionSnapshot(tx, scope) {
  const [confirmed, queue] = await Promise.all([
    listConfirmedRowsByEntityInTransaction(tx, scope, CORRECTION_ENTITY),
    listOperationsInTransaction(tx, scope),
  ])
  return { rows: projectRows(confirmed, queue, correctionProjectors).rows, queue }
}

async function checkRequire(tx, scope, { correction_id, task_id, student_id }, earlier = []) {
  if (earlier.some(item => item.type === 'correction.require' && item.payload.correction_id === correction_id)) {
    return { kind: 'correction_id_used' }
  }
  if (earlier.some(item => item.type === 'correction.require' && item.payload.task_id === task_id &&
      item.payload.student_id === student_id)) return { kind: 'correction_open' }
  const [{ rows }, submissions] = await Promise.all([
    correctionSnapshot(tx, scope),
    listConfirmedRowsByEntityInTransaction(tx, scope, 'submission'),
  ])
  const submission = submissions.find(row => sameAssignment(row.key, { task_id, student_id }))?.value
  if (submission && (submission.assignment_active === false || ['exempt', 'leave'].includes(submission.status))) {
    return { kind: 'correction_submission_ineligible' }
  }
  if (rows.some(row => row.key.correction_id === correction_id)) return { kind: 'correction_id_used' }
  if (rows.some(row => row.value?.task_id === task_id && row.value.student_id === student_id &&
      blocksNewCorrection(row))) return { kind: 'correction_open' }
}

async function checkConfirm(tx, scope, { correction_id }, earlier = []) {
  if (earlier.some(item => touchesRound(item, correction_id))) {
    return { kind: 'correction_not_open' }
  }
  const { rows, queue } = await correctionSnapshot(tx, scope)
  const round = rows.find(row => row.key.correction_id === correction_id)
  if (!isOpenCorrection(round?.value?.status) || round.incomplete ||
      round.pendingOperations.some(item => item.status === 'cancelling') ||
      queue.some(item => touchesRound(item, correction_id))) {
    return { kind: 'correction_not_open' }
  }
  const basis = await resolveExpectInTransaction(tx, scope, describeCorrection({ payload: { correction_id } }).subject)
  // 「記訂正」可接續處理，同輪其餘待送（含未投影的撤銷）要先定案。
  if (basis.after_op && basis.after_op !== round.pendingOperations.at(-1)?.op_id) {
    return { kind: 'correction_not_open' }
  }
}

function touchesRound(item, id) {
  return (['correction.confirm', 'correction.cancel', REDO_CORRECTION, SET_CORRECTION_DUE].includes(item.type) &&
    item.payload.correction_id === id) || item.type === REDO_CORRECTION && item.payload.next_correction_id === id
}

export async function activeCorrectionAssignment(tx, scope, value) {
  const [tasks, students, queue] = await Promise.all([
    listConfirmedRowsByEntityInTransaction(tx, scope, 'task'),
    listConfirmedRowsByEntityInTransaction(tx, scope, 'student'),
    listOperationsInTransaction(tx, scope),
  ])
  const task = tasks.find(row => row.key.task_id === value.task_id)
  const student = students.find(row => row.key.student_id === value.student_id)
  const deactivating = queue.some(({ type, payload }) =>
    type === 'task.void' && payload.task_id === value.task_id ||
    type === 'student.set_enrollment' && payload.student_id === value.student_id && !enrolled(payload.enrollment_status))
  return Boolean(task?.value && !task.incomplete && !task.value.voided && !student?.incomplete &&
    enrolled(student?.value?.enrollment_status) && !deactivating)
}

const checkRoundAction = redo => async (tx, scope, { correction_id, next_correction_id }, earlier = []) => {
  const unavailable = { kind: 'correction_not_open' }
  const { rows } = await correctionSnapshot(tx, scope)
  const round = rows.find(row => row.key.correction_id === correction_id)
  if (!round?.value || round.incomplete || round.pendingOperations.length || !Number.isInteger(round.rev) ||
      !(await activeCorrectionAssignment(tx, scope, round.value))) return unavailable
  const related = relatedCorrectionRounds(rows, round.value)
  if (redo ? !canRedoCorrection(round, related) : !isOpenCorrection(round.value.status)) return unavailable
  for (const entry of related) {
    const id = entry.key.correction_id
    if (entry.pendingOperations.length || earlier.some(item => touchesRound(item, id)) ||
        (await resolveExpectInTransaction(tx, scope, correctionTarget(id))).after_op) return unavailable
  }
  if (redo && (rows.some(row => row.key.correction_id === next_correction_id) ||
      earlier.some(item => item.payload.correction_id === next_correction_id ||
        item.payload.next_correction_id === next_correction_id))) return { kind: 'correction_id_used' }
}

export const definitions = [{
  type: 'correction.require',
  prepare: prepareRequire,
  project: projectRequire,
  describeTargets: describeCorrection,
  checkInTransaction: checkRequire,
  requiresConnection: false,
}, {
  type: 'correction.confirm',
  prepare: prepareConfirm,
  project: correctionProjectors['correction.confirm'],
  describeTargets: describeCorrection,
  checkInTransaction: checkConfirm,
  requiresConnection: false,
}, {
  type: 'correction.cancel',
  prepare: prepareCancel,
  project: correctionProjectors['correction.cancel'],
  describeTargets: describeCorrection,
  checkInTransaction: checkConfirm,
  requiresConnection: false,
}, {
  type: REDO_CORRECTION,
  prepare: prepareRedo,
  project: projectRedo,
  describeTargets: describeRedo,
  checkInTransaction: checkRoundAction(true),
  requiresConnection: false,
}, {
  type: SET_CORRECTION_DUE,
  prepare: prepareDue,
  project: projectDue,
  describeTargets: describeCorrection,
  checkInTransaction: checkRoundAction(false),
  requiresConnection: false,
}]
