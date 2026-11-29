import { MARKS, SKIP_REASONS, STATUSES } from '../checkin/checkin-model.js'
import { applyResultSettlement } from '../checkin-result/result-evidence.js'
import { decodeReadResponse, invalidResponse, isSequence } from './read-response.js'

const path = '/api/v2/read/checkin-round'
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' && value.length > 0
const timestamp = value => text(value) && Number.isFinite(Date.parse(value))
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  timestamp(value) && new Date(value).toISOString().startsWith(value)
const statuses = new Set([...Object.keys(STATUSES), 'unknown'])
const marks = new Set(['on_time', ...MARKS])
const settled = new Set(['committed', 'rejected', 'cancelled'])
const identity = row => object(row) && text(row.student_id) && typeof row.name === 'string' &&
  (row.seat === null || Number.isSafeInteger(row.seat))

function validOriginal(row) {
  return identity(row) && text(row.op_id) && marks.has(row.mark) && statuses.has(row.before) &&
    typeof row.automatic === 'boolean' && (!row.automatic || row.mark === 'on_time') &&
    (row.estimated_deduction === null || isSequence(row.estimated_deduction))
}

function validRound(round, { taskId, roundId }) {
  return object(round) && round.v === 1 && round.task_id === taskId && text(round.round_id) &&
    (!roundId || round.round_id === roundId) && text(round.title) && text(round.created_by) &&
    isSequence(round.registered_seq) && round.registered_seq > 0 &&
    timestamp(round.registered_at) && timestamp(round.device_created_at) &&
    day(round.view_date) &&
    Array.isArray(round.originals) && round.originals.length > 0 && round.originals.every(validOriginal) &&
    round.originals[0].op_id === round.round_id &&
    round.batch_id === (round.originals.length === 1 ? null : round.round_id) &&
    Array.isArray(round.skipped) && round.skipped.every(row => identity(row) && Object.hasOwn(SKIP_REASONS, row.reason)) &&
    new Set([...round.originals, ...round.skipped].map(row => row.student_id)).size === round.originals.length + round.skipped.length
}

function validEvidence(item, origIds) {
  if (!object(item) || !origIds.has(item.op_id) || item.receipt?.op_id !== item.op_id ||
      !settled.has(item.receipt.status)) return false
  const original = item.receipt
  if (original.status === 'committed' && !validCommittedReceipt(original)) return false
  const undo = item.undo_receipt
  return undo === null || (original.status === 'committed' && undo?.status === 'committed' && validCommittedReceipt(undo) &&
    text(undo.op_id) && undo.result?.undo?.target_op_id === item.op_id)
}

function validCommittedReceipt(receipt) {
  return object(receipt.result) && Array.isArray(receipt.result.effects_added) &&
    Array.isArray(receipt.result.effects_reversed) &&
    (receipt.warnings == null || (Array.isArray(receipt.warnings) && receipt.warnings.every(object)))
}

function readEligibility(items, originals, receipts, taskId) {
  if (items === undefined) return new Map()
  if (!Array.isArray(items) || items.length !== originals.length) return null
  const codes = new Map(items.map(item => [item?.op_id, item?.code]))
  for (const original of originals) {
    const code = codes.get(original.op_id)
    if (typeof code !== 'string' || !/^[A-Z][A-Z_]*$/.test(code)) return null
    if (code !== 'OK') continue
    const evidence = receipts.get(original.op_id)
    const receipt = evidence?.receipt
    if (receipt?.status !== 'committed' || receipt.result.noop !== false || evidence.undo_receipt ||
        !Array.isArray(receipt.changes) || !receipt.changes.every(change =>
          object(change) && text(change.entity) && object(change.key) &&
          isSequence(change.rev) && isSequence(change.prev_rev)) ||
        !receipt.changes.some(change => change.entity === 'submission' && change.key.task_id === taskId &&
          change.key.student_id === original.student_id && change.rev !== change.prev_rev)) return null
  }
  return codes
}

export function decodeCheckinRound(response, selection) {
  if (response?.kind === 'gas_error' && response.code === 'ROUTE_NOT_ALLOWED') return { kind: 'route_unavailable' }
  if (response?.kind === 'lost') {
    if (response.reason?.endsWith('_timeout')) return { kind: 'timeout' }
    if (response.reason === 'invalid_envelope') return invalidResponse()
  }
  if (response?.kind === 'http' && response.status === 404) {
    try {
      const body = JSON.parse(response.bodyText)
      if (body?.error?.code === 'NOT_FOUND') return { kind: 'task_not_found' }
      if (body?.statusCode === 404 && body.error === 'Not Found') return { kind: 'route_unavailable' }
      return invalidResponse()
    } catch {
      // 舊的轉送站可能用 HTML 或純文字回覆沒有這條路由。
      return { kind: 'route_unavailable' }
    }
  }
  const result = decodeReadResponse(response)
  if (result.kind !== 'body') {
    if (result.kind === 'invalid_response' && response?.kind === 'http' && response.status >= 500) return { kind: 'server_error' }
    return result
  }
  const { body } = result
  if (!object(body) || body.v !== 1 || !timestamp(body.server_time) || !isSequence(body.class_seq) ||
      !Array.isArray(body.receipts)) return invalidResponse()
  if (body.round === null) return body.receipts.length === 0 ? { kind: 'empty' } : invalidResponse()
  const round = body.round
  if (!validRound(round, selection)) return invalidResponse()
  const origIds = new Set(round.originals.map(row => row.op_id))
  if (origIds.size !== round.originals.length || !body.receipts.every(item => validEvidence(item, origIds))) return invalidResponse()
  const receipts = new Map(body.receipts.map(item => [item.op_id, item]))
  if (receipts.size !== body.receipts.length) return invalidResponse()
  const eligibility = readEligibility(body.undo_eligibility, round.originals, receipts, round.task_id)
  if (!eligibility) return invalidResponse()
  const person = row => ({ studentId: row.student_id, name: row.name, seat: row.seat })
  return {
    kind: 'round',
    snapshot: {
      classSeq: body.class_seq,
      round: {
        roundId: round.round_id, taskId: round.task_id, title: round.title, date: round.view_date,
        createdAt: Date.parse(round.device_created_at), registeredSeq: round.registered_seq,
        rows: round.originals.map(original => {
          const row = { ...person(original), opId: original.op_id, mark: original.mark, before: original.before,
            automatic: original.automatic, estimatedDeduction: original.estimated_deduction,
            undoCode: eligibility.get(original.op_id) }
          const evidence = receipts.get(row.opId)
          if (!evidence) return row
          const { receipt, undo_receipt: undo } = evidence
          const settled = applyResultSettlement(row, round.task_id, { op_id: row.opId, kind: receipt.status, receipt })
          return undo ? applyResultSettlement(settled, round.task_id, { op_id: undo.op_id, kind: undo.status, receipt: undo }) : settled
        }),
        skipped: round.skipped.map(row => ({ ...person(row), reason: SKIP_REASONS[row.reason] })),
      },
    },
  }
}

export async function fetchCheckinRound(transport, selection, { token, signal } = {}) {
  const { classId, taskId, roundId, includeUndoEligibility } = selection
  if (signal?.aborted) return { kind: 'stopped' }
  if (!transport) return { kind: 'route_unavailable' }
  const bodyText = JSON.stringify({ class_id: classId, task_id: taskId, ...(roundId ? { round_id: roundId } : {}),
    ...(includeUndoEligibility && { include_undo_eligibility: true }) })
  try {
    const response = await transport.send({ path, token, bodyText })
    return signal?.aborted ? { kind: 'stopped' } : decodeCheckinRound(response, selection)
  } catch {
    return { kind: signal?.aborted ? 'stopped' : 'unreachable' }
  }
}
