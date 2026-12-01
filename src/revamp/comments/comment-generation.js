import { hasCommentText } from './comment-model.js'

export const generationErrors = Object.freeze({
  GENERATION_TIMEOUT: '評語產生逾時，請重按產生',
  WALLE_FAILED: '評語產生失敗，請重按產生',
  WALLE_BUSY: '評語產生忙碌中，請稍後重按產生',
  WALLE_DISABLED: '評語產生功能尚未啟用',
  INVALID_GENERATED_RESULT: '產生結果不符格式，請重按產生',
  GENERATION_INTERRUPTED: '產生中斷，請重按產生',
})

export const generationMessage = code => Object.hasOwn(generationErrors, code) ? generationErrors[code] :
  Object.values(generationErrors).includes(code) ? code : generationErrors.WALLE_FAILED

export const sameCommentTarget = (left, right) => left?.student_id === right.student_id && left?.semester === right.semester

export function generationOutcome(request, stream, row, syncedSeq, receipt) {
  if (receipt?.result?.noop) return { kind: 'unknown' }
  const accepted = stream.find(item => item.type === 'comment.request_generation' &&
    item.op_id === request.op_id && sameCommentTarget(item.payload, request.payload))
  if (!accepted || accepted.class_seq > syncedSeq) return { kind: 'waiting' }
  const result = stream.find(item => item.actor_kind === 'system' && item.type === 'comment.apply_generated' &&
    item.payload?.request_op_id === request.op_id && item.class_seq > accepted.class_seq &&
    sameCommentTarget(item.payload, request.payload))
  if (result?.class_seq > syncedSeq || row?.incomplete || !row) return { kind: 'waiting' }
  if (result) {
    if (!Object.hasOwn(result.payload, 'error')) return { kind: 'done', result }
    const message = generationMessage(result.payload.error)
    const kind = message === generationErrors.WALLE_DISABLED ? 'disabled' : message === generationErrors.WALLE_BUSY ? 'busy' : 'failed'
    return { kind, message, result }
  }
  return { kind: row.value?.generation_status === 'generating' ? 'waiting' : 'unknown' }
}

export function generationEligible(person, batch = false, observation = person?.projected.observation) {
  if (!person?.expect) return false
  const { projected } = person
  return hasCommentText(observation) && !(projected.comment_locked && projected.motto_locked) &&
    projected.generation_status !== 'generating' && !(batch && person.completed)
}

export function suggestionFields(projected, suggestion) {
  return Object.fromEntries(['comment', 'motto'].filter(field =>
    !projected[field + '_locked'] && hasCommentText(suggestion?.[field])).map(field => [field, suggestion[field]]))
}

export function suggestionFor(data, person, semester, late) {
  const candidate = late ?? person.confirmed.suggestion
  if (!candidate || typeof candidate.request_op_id !== 'string') return null
  const matches = op => sameCommentTarget(op.payload, { student_id: person.id, semester })
  const result = data.stream.find(op => op.type === 'comment.apply_generated' && op.actor_kind === 'system' &&
    op.payload?.request_op_id === candidate.request_op_id && matches(op))
  if (result && data.stream.some(op => op.type === 'comment.apply_generated' && op.actor_kind === 'system' &&
    op.class_seq <= data.state.readSyncedSeq && op.class_seq > result.class_seq && matches(op) && !Object.hasOwn(op.payload, 'error'))) return null
  const entry = data.drafts.find(({ draft }) => draft?.kind === 'comment-suggestion' &&
    draft.studentId === person.id && draft.semester === semester && draft.requestId === candidate.request_op_id)?.draft
  if (entry?.operationId && (person.confirmedRow?.last_op_id === entry.operationId ||
    data.stream.some(op => op.type === 'comment.save' && op.op_id === entry.operationId && matches(op)))) return null
  return { candidate, pending: Boolean(entry && data.queued.some(op => op.op_id === entry.operationId)) }
}
