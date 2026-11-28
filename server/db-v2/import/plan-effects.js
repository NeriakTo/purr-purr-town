export const effectColumns = [
  'class_id', 'effect_id', 'student_id', 'event', 'subject_kind', 'subject_key',
  'rule_id', 'rule_rev', 'root_transaction_id', 'status', 'origin', 'lineage_id',
  'suggested_transaction_id', 'created_op_id', 'reversed_op_id',
]

export function mapEffects(rows, mode, errors) {
  const submissions = new Map(rows.submissions.map(row => [row.id, row]))
  const lineages = new Set()
  const matchedSubmissions = new Set()
  return rows.legacy_effects.map(row => {
    const { id, class_id, student_id, task_id, submission_id, source_path: path } = row
    const isCandidate = row.link_state === 'candidate'
    if (mode === 'formal' && isCandidate) {
      errors.push({ code: 'UNRULED_EFFECT_CANDIDATE', path, value: submission_id })
    }
    const submission = submissions.get(submission_id)
    if (!submission || submission.class_id !== class_id || submission.task_id !== task_id
      || submission.student_id !== student_id) {
      errors.push({ code: 'INVALID_EFFECT_SUBMISSION', path, value: submission_id })
    }
    if (matchedSubmissions.has(submission_id)) {
      errors.push({ code: 'DUPLICATE_EFFECT_SUBMISSION', path, value: submission_id })
    }
    matchedSubmissions.add(submission_id)
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) {
      errors.push({ code: 'INVALID_EFFECT_ID', path, value: id })
    } else if (lineages.has(id)) {
      errors.push({ code: 'DUPLICATE_EFFECT_LINEAGE', path, value: id })
    }
    lineages.add(id)
    return {
      class_id, effect_id: id, student_id, event: null, subject_kind: 'task', subject_key: task_id,
      rule_id: null, rule_rev: null, root_transaction_id: null, status: 'legacy_unresolved',
      origin: 'legacy', lineage_id: id,
      suggested_transaction_id: isCandidate ? row.transaction_id : null,
      created_op_id: null, reversed_op_id: null,
    }
  })
}
