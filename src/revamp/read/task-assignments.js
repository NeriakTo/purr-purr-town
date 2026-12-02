export const NOT_ASSIGNED = 'not-assigned'
export const UNKNOWN_ASSIGNMENT = 'assignment-unknown'
export const ASSIGNMENT_LOADING = '載入中'

export function hasAssignedStatus(status) {
  return status != null && status !== NOT_ASSIGNED && status !== UNKNOWN_ASSIGNMENT
}

export function assignmentStatus(task, studentId, submission) {
  // 人工重建或停用的實際繳交列優先於原始發布名單。
  if (submission?.assignment_active === false) return NOT_ASSIGNED
  if (submission?.status) return submission.status

  const evidence = task?.assignmentEvidence
  if (evidence === null || submission) return UNKNOWN_ASSIGNMENT
  if (evidence?.assignees) return evidence.assignees.has(studentId) ? UNKNOWN_ASSIGNMENT : NOT_ASSIGNED
  if (evidence?.receipt || evidence?.addedSinceImport?.has(studentId)) return NOT_ASSIGNED
  // 完整讀取後沒有發布操作的舊任務，保留歷史缺列補記。
  return 'pending'
}

export function withTaskAssignments(rows, confirmed, queue, operations, state) {
  const readComplete = Number.isSafeInteger(state.readSyncedSeq) && state.readSyncedSeq >= state.seenSeq
  const publications = new Map()
  const addedSinceImport = new Set()
  for (const { type, payload } of [...operations, ...queue]) {
    if (type === 'task.create' && payload?.task_id) {
      publications.set(payload.task_id, Array.isArray(payload.assignee_ids) && payload.assignee_ids.length
        ? { assignees: new Set(payload.assignee_ids) } : null)
    } else if (type === 'student.add' && payload?.student_id) {
      addedSinceImport.add(payload.student_id)
    }
  }
  const initialSubmissions = new Set(confirmed.filter(row => row.entity === 'submission' &&
    row.rev === 1 && !row.incomplete && row.last_op_id && row.value?.assignment_active === true)
    .map(row => JSON.stringify([row.key.task_id, row.last_op_id])))
  const legacy = { addedSinceImport }

  return rows.map(row => {
    if (row.entity !== 'task') return row
    const taskId = row.key.task_id
    let assignmentEvidence = null
    if (publications.has(taskId)) {
      assignmentEvidence = publications.get(taskId)
    } else if (!row.incomplete && row.rev === 1 && row.last_op_id) {
      // 直接收據在同一交易寫入任務及全部原指派列，操作串流可能還沒讀回。
      if (initialSubmissions.has(JSON.stringify([taskId, row.last_op_id]))) assignmentEvidence = { receipt: true }
    } else if (readComplete && !row.incomplete && row.rev > 0) {
      assignmentEvidence = legacy
    }
    return { ...row, assignmentEvidence }
  })
}
