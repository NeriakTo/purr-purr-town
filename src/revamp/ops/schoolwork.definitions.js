import { InvalidOperationInput, requireId } from './validation.js'

const SUBMISSION_STATUSES = new Set(['pending', 'on_time', 'late', 'missing', 'leave', 'exempt', 'makeup'])
const PROPOSAL_STATUSES = new Set(['on_time', 'late', 'missing', 'pending'])
export const PROPOSAL_ENTITY = 'submission_proposal'

function submissionKey({ task_id, student_id }) {
  return { task_id, student_id }
}

function validatedKey(input) {
  const key = submissionKey(input)
  requireId(key.task_id, 'task_id')
  requireId(key.student_id, 'student_id')
  return key
}

function describeSubmission({ payload }) {
  const target = { entity: 'submission', key: submissionKey(payload) }
  return { expectTarget: target, targets: [target], subject: target }
}

function prepareStatus(input) {
  const key = validatedKey(input)
  const { status, only_if_no_proposal } = input
  if (!SUBMISSION_STATUSES.has(status)) throw new InvalidOperationInput('status', '繳交狀態不合法')
  if (only_if_no_proposal !== undefined && typeof only_if_no_proposal !== 'boolean') {
    throw new InvalidOperationInput('only_if_no_proposal', '防止覆蓋提議的旗標須為布林值')
  }
  const payload = { ...key, status }
  if (only_if_no_proposal === true) payload.only_if_no_proposal = true
  return { payload, expect: 'auto' }
}

function projectStatus({ payload }, readValue) {
  const key = submissionKey(payload)
  const { status } = payload
  const current = readValue('submission', key)
  const rows = [{ entity: 'submission', key, value: { status, assignment_active: true } }]
  if (current?.assignment_active !== true || current.status !== status) {
    rows.push({ entity: PROPOSAL_ENTITY, key, value: { proposed_status: null, op_id: null } })
  }
  return rows
}

function describeProposal({ payload }) {
  return { targets: [], subject: { entity: 'submission', key: submissionKey(payload) } }
}

function prepareProposal(input) {
  const key = validatedKey(input)
  const { proposed_status } = input
  if (!PROPOSAL_STATUSES.has(proposed_status)) throw new InvalidOperationInput('proposed_status', '提議狀態不合法')
  return { payload: { ...key, proposed_status } }
}

function projectProposal({ payload, op_id }) {
  return [{
    entity: PROPOSAL_ENTITY,
    key: submissionKey(payload),
    value: { proposed_status: payload.proposed_status === 'pending' ? null : payload.proposed_status, op_id },
  }]
}

export const definitions = [{
  type: 'submission.set_status',
  prepare: prepareStatus,
  project: projectStatus,
  describeTargets: describeSubmission,
  requiresConnection: false,
}, {
  type: 'submission.propose',
  prepare: prepareProposal,
  project: projectProposal,
  describeTargets: describeProposal,
  requiresConnection: false,
}]
