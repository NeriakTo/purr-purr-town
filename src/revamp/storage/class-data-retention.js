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

export function summarizeUnfinishedClassData(operations, attention, drafts, histories) {
  const items = new Map()
  const add = ({ accountId, classId }, kind, id, identity = 'operation') => {
    const key = JSON.stringify([accountId, classId, identity, id])
    if (!items.has(key)) items.set(key, kind)
  }
  for (const row of operations) add(row, 'queue', row.op_id)
  for (const row of attention) add(row, 'attention', row.op_id)
  const pendingDrafts = drafts.map(row => [row, draftOperations(row)])
  for (const [row, pending] of pendingDrafts) {
    if (pending !== null) continue
    const taskId = row.draft?.taskId
    if (text(taskId) && row.draft.generation && row.draftId === JSON.stringify(['teacher-checkin', taskId])) {
      add(row, 'checkin', row.draftId, 'draft')
    }
  }
  for (const [row, pending] of pendingDrafts) {
    for (const opId of pending ?? []) add(row, 'restore', opId)
  }
  for (const record of histories) {
    for (const round of historyRounds(record)) {
      for (const row of [...(round.rows ?? []), ...(round.outstanding ?? [])]) {
        if (awaitingAutomaticUndo(row)) add(record, 'restore', row.opId)
      }
    }
  }
  for (const [row, pending] of pendingDrafts) {
    if (pending === null) add(row, 'other', row.draftId, 'draft')
  }
  const counts = { queue: 0, attention: 0, checkin: 0, restore: 0, other: 0 }
  for (const kind of items.values()) counts[kind]++
  return {
    ...counts, total: items.size,
    members: [...items].sort(([a], [b]) => a < b ? -1 : Number(a > b)),
    inFlight: operations.some(row => row.status === 'sending' || row.status === 'cancelling'),
    forbidden: operations.some(row => row.cancelCode === 'CLASS_FORBIDDEN') ||
      attention.some(row => row.reason === 'CANCEL_CLASS_FORBIDDEN'),
  }
}
