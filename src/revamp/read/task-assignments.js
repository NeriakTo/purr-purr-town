export const NOT_ASSIGNED = 'not-assigned'
export const UNKNOWN_ASSIGNMENT = 'assignment-unknown'
export const ASSIGNMENT_LOADING = '載入中'
export const ALL_ASSIGNED = '全班'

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

export function assignmentSummary(rows, task) {
  if (!task || task.incomplete) return ''
  const students = rows.filter(row => row.entity === 'student')
  const submissions = rows.filter(row => row.entity === 'submission' && row.key.task_id === task.key.task_id)
  const coverage = assignmentCoverage(students, task, submissions)
  if (!coverage) return ''
  return coverage.all ? ALL_ASSIGNED : `選了 ${coverage.count} 人`
}

export function assignmentCoverage(students, task, taskSubmissions) {
  if (task.incomplete || students.some(row => row.incomplete && !row.value?.enrollment_status)) return null
  const roster = students.filter(row => row.value?.enrollment_status === 'enrolled')
  if (!roster.length) return null
  const submissions = new Map(taskSubmissions.map(row => [row.key.student_id, row]))
  const assigned = new Set(task.assignmentEvidence?.assignees)
  for (const [id, row] of submissions) {
    if (row.incomplete || row.value?.assignment_active === false) assigned.delete(id)
    else if (hasAssignedStatus(assignmentStatus(task, id, row.value))) assigned.add(id)
  }
  let all = true
  for (const row of roster) {
    const id = row.key.student_id
    const submission = submissions.get(id)
    if (row.incomplete || submission?.incomplete) return null
    if (assigned.has(id)) continue
    const status = assignmentStatus(task, id, submission?.value)
    if (hasAssignedStatus(status)) assigned.add(id)
    else if (status === NOT_ASSIGNED) all = false
    else return null
  }
  return { all, count: all ? roster.length : roster.filter(row => assigned.has(row.key.student_id)).length }
}

export function withTaskAssignments(rows, confirmed, queue, operations, state) {
  const readComplete = Number.isSafeInteger(state.readSyncedSeq) && state.readSyncedSeq >= state.seenSeq
  const publications = new Map()
  const addedSinceImport = new Set()
  for (const { type, payload, publishForClass } of [...operations, ...queue]) {
    if (type === 'task.create' && payload?.task_id) {
      publications.set(payload.task_id, Array.isArray(payload.assignee_ids) && payload.assignee_ids.length
        ? { assignees: new Set(payload.assignee_ids), publishForClass } : null)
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
