import { awaitingAutomaticUndo, historyRounds } from '../checkin-result/history-record.js'

const text = value => typeof value === 'string' && value.length > 0
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const ids = value => Array.isArray(value) && value.every(text)

function correctionOperations(draft) {
  if (!Array.isArray(draft)) return null
  const pending = []
  for (const batch of draft) {
    if (!text(batch?.id) || !Array.isArray(batch.rows) || !batch.rows.length) return null
    for (const row of batch.rows) {
      if (!text(row?.operation?.op_id) || !text(row.operation.payload?.correction_id) ||
          !['pending', 'committed', 'rejected', 'cancelled', 'missing'].includes(row.original?.kind) ||
          (row.undo != null && (!text(row.undo.opId) ||
            !['pending', 'committed', 'rejected', 'cancelled', 'missing'].includes(row.undo.kind)))) return null
      if (row.original.kind === 'pending' || (row.abandonRequested && row.original.kind === 'committed' &&
          row.original.receipt?.result?.noop === false && !row.undo)) pending.push(row.operation.op_id)
      if (row.undo?.kind === 'pending') pending.push(row.undo.opId)
    }
  }
  return pending
}

// null 代表須保留，但沒有可以和待送或需要處理比對的操作編號。
function draftOperations({ draftId, draft }) {
  if (draftId === 'task-overview-restore') {
    return object(draft) && Object.values(draft).every(text) ? Object.keys(draft) : null
  }
  if (draftId === 'village-history-restore') {
    return Array.isArray(draft) && draft.every(item => text(item?.op_id)) ? draft.map(item => item.op_id) : null
  }
  if (draftId === 'village-history-resolutions') {
    return Array.isArray(draft) && draft.every(item =>
      ids([item?.task, item?.student, item?.resolution, item?.update])) ? [] : null
  }
  if (draftId === 'correction-results') return correctionOperations(draft)
  if (draft?.kind === 'comment-suggestion' && text(draft.operationId) &&
      ids([draft.studentId, draft.semester, draft.requestId]) &&
      draftId === JSON.stringify(['comment-suggestion', draft.studentId, draft.semester, draft.requestId])) return []
  return null
}

export function unfinishedClassDataCount(operations, attention, drafts, histories) {
  const represented = new Set()
  const add = ({ accountId, classId }, opId) => represented.add(JSON.stringify([accountId, classId, opId]))
  for (const row of [...operations, ...attention]) add(row, row.op_id)
  let withoutOperation = 0
  for (const row of drafts) {
    const pending = draftOperations(row)
    if (pending === null) withoutOperation++
    else for (const opId of pending) add(row, opId)
  }
  for (const record of histories) {
    for (const round of historyRounds(record)) {
      for (const row of [...(round.rows ?? []), ...(round.outstanding ?? [])]) {
        if (awaitingAutomaticUndo(row)) add(record, row.opId)
      }
    }
  }
  return represented.size + withoutOperation
}
