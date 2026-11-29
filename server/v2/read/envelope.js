import { validateClassEnvelope } from '../ops/envelope.js'
import { isV4ClassId } from '../ops/class-access.js'
import { RequestError } from '../errors.js'
import { decodeCursor } from './cursor.js'

export function readClassEnvelope(body) {
  validateClassEnvelope(body)
  return { classId: body.class_id }
}

export function readChangesEnvelope(body) {
  const { classId } = readClassEnvelope(body)
  const sinceSeq = body.since_seq
  if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) throw new RequestError('BAD_ENVELOPE')
  return { classId, sinceSeq }
}

export function readStateEnvelope(body) {
  const { classId } = readClassEnvelope(body)
  const cursor = body.cursor === undefined ? undefined : decodeCursor(body.cursor)
  return { classId, cursor }
}

export function readCheckinRoundEnvelope(body) {
  const { classId } = readClassEnvelope(body)
  const { task_id: taskId, round_id: roundId, include_undo_eligibility: includeUndoEligibility } = body
  if (classId.length > 512 || classId.includes('\u0000')
    || typeof taskId !== 'string' || taskId.length === 0 || taskId.length > 512 || taskId.includes('\u0000')
    || (roundId !== undefined && (roundId?.length !== 36 || !isV4ClassId(roundId)))
    || (includeUndoEligibility !== undefined && typeof includeUndoEligibility !== 'boolean')) {
    throw new RequestError('BAD_ENVELOPE')
  }
  return { classId, taskId, roundId: roundId ?? null, includeUndoEligibility }
}
