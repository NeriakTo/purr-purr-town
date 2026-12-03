import { generationOutcome, sameCommentTarget } from './comment-generation.js'

const limit = 15
export const commentHistoryKey = ({ student_id, semester }) => JSON.stringify([student_id, semester])
export const commentBody = value => value?.comment ?? ''

export function alignCommentHistory(history, value) {
  return history?.values[history.index] === value ? history : { values: [value], index: 0 }
}

export function appendCommentHistory(history, before, value) {
  const current = alignCommentHistory(history, before)
  if (before === value) return current
  const values = [...current.values.slice(0, current.index + 1), value].slice(-limit)
  return { values, index: values.length - 1 }
}

export function stepCommentHistory(history, direction) {
  const index = history.index + direction
  return index >= 0 && index < history.values.length ? { ...history, index } : null
}

export function generatedCommentChange(request, result, row, before, startingRev) {
  const { payload } = result
  const { comment } = payload
  // 正式讀取不一定帶操作 ID。相同請求成立與直接寫入各推進一版。
  const matchesVersion = row?.last_op_id ? row.last_op_id === result.op_id
    : Number.isSafeInteger(startingRev) && row?.rev === startingRev + 2
  if (payload.request_op_id !== request.op_id || !sameCommentTarget(payload, request.payload) ||
      Object.hasOwn(payload, 'error') || typeof comment !== 'string' || comment === before ||
      !matchesVersion || row.value?.comment !== comment || row.value.comment_locked ||
      row.value.suggestion?.request_op_id === request.op_id) return null
  return comment
}

export function createCommentHistory() {
  const entries = new Map()
  const requests = new Map()

  function view(entry) {
    return {
      timeline: entry?.timeline,
      awaitingAdoption: Boolean(entry && [...entry.operations.values()].some(Boolean)),
    }
  }

  function write(target, timeline, operation, adoption = false) {
    const key = commentHistoryKey(target)
    const operations = entries.get(key)?.operations ?? new Map()
    if (operation) operations.set(operation.op_id, adoption)
    entries.set(key, { timeline, operations })
  }

  function record(target, before, value, operation, adoption = false) {
    if (value !== before) write(target, appendCommentHistory(entries.get(commentHistoryKey(target))?.timeline, before, value), operation, adoption)
  }

  function watchGeneration(request, before, startingRev) {
    requests.set(commentHistoryKey(request.payload), { request, before, startingRev })
  }

  function reconcile(snapshot) {
    if (!entries.size && !requests.size) return
    const indexed = rows => new Map(rows.filter(row => row.entity === 'comment').map(row => [commentHistoryKey(row.key), row]))
    const projected = indexed(snapshot.rows)
    const confirmed = indexed(snapshot.confirmed)
    const queued = new Set(snapshot.queued.map(op => op.op_id))
    const rejected = new Set(snapshot.attention.map(({ operation }) => operation.op_id))
    const committed = new Set(snapshot.stream.filter(op => op.type === 'comment.save').map(op => op.op_id))
    for (const [key, { request, before, startingRev }] of requests) {
      if (rejected.has(request.op_id)) {
        requests.delete(key)
        continue
      }
      if (queued.has(request.op_id)) continue
      if (!snapshot.state.readSyncedSeq || snapshot.state.readSyncedSeq < snapshot.state.seenSeq) continue
      const row = confirmed.get(key)
      const outcome = generationOutcome(request, snapshot.stream, row, snapshot.state.readSyncedSeq)
      if (outcome.kind === 'waiting') continue
      requests.delete(key)
      if (outcome.kind !== 'done') continue
      const value = generatedCommentChange(request, outcome.result, row, before, startingRev)
      if (value !== null) record(request.payload, before, value)
    }
    for (const [key, entry] of entries) {
      const row = projected.get(key)
      if (row?.incomplete) continue
      const value = commentBody(row?.value)
      let reset = false
      for (const [id, adoption] of entry.operations) {
        if (queued.has(id)) continue
        entry.operations.delete(id)
        if (rejected.has(id) || adoption && confirmed.get(key)?.last_op_id !== id && !committed.has(id)) reset = true
      }
      entry.timeline = alignCommentHistory(reset ? null : entry.timeline, value)
    }
  }

  return {
    read: target => view(entries.get(commentHistoryKey(target))),
    snapshot: () => new Map([...entries].map(([key, entry]) => [key, view(entry)])),
    write, record, watchGeneration, reconcile,
  }
}
