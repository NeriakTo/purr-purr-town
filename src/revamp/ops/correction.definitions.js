import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { listOperationsInTransaction, resolveExpectInTransaction } from '../storage/queue-storage.js'
import { InvalidOperationInput, newEntityId, requireCalendarDay, requireId, requireText } from './validation.js'

export const CORRECTION_ENTITY = 'correction'
export const isOpenCorrection = status => status === 'required' || status === 'returned'

export function blocksNewCorrection(row) {
  return isOpenCorrection(row.value?.status) ||
    (['confirmed', 'cancelled'].includes(row.value?.status) && row.pendingOperations?.length > 0)
}

function describeCorrection({ payload }) {
  const target = { entity: CORRECTION_ENTITY, key: { correction_id: payload.correction_id } }
  return { expectTarget: target, targets: [target], subject: target }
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

function projectRequire({ payload }) {
  const { correction_id, ...fields } = payload
  return [{ entity: CORRECTION_ENTITY, key: { correction_id }, value: { ...fields, status: 'required' } }]
}

const projectStatus = status => ({ payload: { correction_id } }, readValue) => {
  const key = { correction_id }
  if (!readValue(CORRECTION_ENTITY, key)) return []
  return [{ entity: CORRECTION_ENTITY, key, value: { status } }]
}

const correctionProjectors = {
  'correction.require': projectRequire,
  'correction.confirm': projectStatus('confirmed'),
  'correction.cancel': projectStatus('cancelled'),
}

async function projectedCorrections(tx, scope) {
  const [confirmed, queue] = await Promise.all([
    listConfirmedRowsByEntityInTransaction(tx, scope, CORRECTION_ENTITY),
    listOperationsInTransaction(tx, scope),
  ])
  return projectRows(confirmed, queue, correctionProjectors).rows
}

async function checkRequire(tx, scope, { correction_id, task_id, student_id }, earlier = []) {
  if (earlier.some(item => item.type === 'correction.require' && item.payload.correction_id === correction_id)) {
    return { kind: 'correction_id_used' }
  }
  if (earlier.some(item => item.type === 'correction.require' && item.payload.task_id === task_id &&
      item.payload.student_id === student_id)) return { kind: 'correction_open' }
  const rows = await projectedCorrections(tx, scope)
  if (rows.some(row => row.key.correction_id === correction_id)) return { kind: 'correction_id_used' }
  if (rows.some(row => row.value?.task_id === task_id && row.value.student_id === student_id &&
      blocksNewCorrection(row))) return { kind: 'correction_open' }
}

async function checkConfirm(tx, scope, { correction_id }, earlier = []) {
  if (earlier.some(item => ['correction.confirm', 'correction.cancel'].includes(item.type) &&
      item.payload.correction_id === correction_id)) {
    return { kind: 'correction_not_open' }
  }
  const rows = await projectedCorrections(tx, scope)
  const round = rows.find(row => row.key.correction_id === correction_id)
  if (!isOpenCorrection(round?.value?.status) || round.incomplete ||
      round.pendingOperations.some(item => item.status === 'cancelling')) {
    return { kind: 'correction_not_open' }
  }
  const basis = await resolveExpectInTransaction(tx, scope, describeCorrection({ payload: { correction_id } }).subject)
  // 「記訂正」可接續處理，同輪其餘待送（含未投影的撤銷）要先定案。
  if (basis.after_op && basis.after_op !== round.pendingOperations.at(-1)?.op_id) {
    return { kind: 'correction_not_open' }
  }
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
}]
