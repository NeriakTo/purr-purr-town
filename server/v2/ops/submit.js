import { commentRequestType } from '../comments/generation.js'
import { readQuery, writeTransaction } from '../db.js'
import { logError, RequestError } from '../errors.js'
import { precheckClassAccess } from './class-access.js'
import { buildOperation, validateSubmitEnvelope } from './envelope.js'

const submitPath = '/api/v2/ops'
const stopCodes = new Set(['CLASS_FORBIDDEN', 'SERVER_BUSY', 'INTERNAL_ERROR'])

function retryReceipt(opId, code) {
  return { op_id: opId ?? null, status: 'retry', code }
}

async function submitOne({ pool, config, hooks }, op, actor, checkinRound, logger) {
  try {
    return await writeTransaction(pool, config, async client => {
      const { rows: [{ receipt }] } = checkinRound === undefined
        ? await client.query('SELECT ppt.submit_operation($1::jsonb, $2::jsonb) AS receipt', [op, actor])
        : await client.query('SELECT ppt.submit_checkin_operation($1::jsonb, $2::jsonb, $3::jsonb) AS receipt',
          [op, actor, checkinRound])
      await hooks?.beforeCommit?.(op)
      return receipt
    })
  } catch (error) {
    const failure = error instanceof RequestError ? error : new RequestError('INTERNAL_ERROR')
    const opId = typeof op.op_id === 'string' ? op.op_id : null
    // PostgreSQL 的 JSONB 不接受空字元與無效的 Unicode 跳脫。
    if (checkinRound !== undefined && failure.sqlState === '22P05') return retryReceipt(opId, 'BAD_ENVELOPE')
    logError(logger, submitPath, failure)
    return retryReceipt(opId, failure.code)
  }
}

function triggerCommentGeneration(generation, op, classId, receipt) {
  if (op.type !== commentRequestType || receipt.status !== 'committed' || receipt.replayed === true) return
  const source = { class_id: classId, request_op_id: receipt.op_id }
  try {
    generation.trigger(source)
  } catch {
    generation.reportTriggerFailure(source)
  }
}

async function processOperations(context, envelope, actor, logger) {
  const receipts = []
  let stopped = false
  for (const op of envelope.ops) {
    const receipt = stopped
      ? retryReceipt(op.op_id, 'NOT_PROCESSED')
      : await submitOne(context, buildOperation(op, envelope), actor, envelope.checkin_round, logger)
    receipts.push(receipt)
    triggerCommentGeneration(context.commentGeneration, op, envelope.class_id, receipt)
    stopped ||= receipt.status === 'retry' && stopCodes.has(receipt.code)
  }
  return receipts
}

async function buildSubmitResponse({ pool, clock }, classId, receipts) {
  const { rows: [row] } = await readQuery(pool, 'SELECT class_seq FROM ppt.classes WHERE class_id = $1', [classId])
  return { server_time: clock().toISOString(), class_seq: row ? Number(row.class_seq) : null, receipts }
}

export function registerSubmitRoute(app, context) {
  const { pool, authenticateTeacher } = context
  app.post(submitPath, { onRequest: authenticateTeacher }, async (request, reply) => {
    const { actor } = request.teacherSession
    const envelope = request.body
    if (envelope?.checkin_round !== undefined) reply.header('Cache-Control', 'no-store')
    validateSubmitEnvelope(envelope)
    const firstOp = envelope.checkin_round === undefined ? envelope.ops[0] : undefined
    await precheckClassAccess(pool, envelope.class_id, actor, firstOp)
    const receipts = await processOperations(context, envelope, actor, app.log)
    return buildSubmitResponse(context, envelope.class_id, receipts)
  })
}
