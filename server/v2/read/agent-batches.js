const summaryTypes = new Set(['submission.set_status', 'points.adjust', 'points.apply_rule'])

// 其他成員保留結果，詳細業務欄位只投影本次摘要支援的三種操作。
const correctableTypes = new Set([
  'class.create', 'class.update_info', 'student.add', 'student.update_profile', 'student.set_enrollment',
  'student.set_exempt_rules', 'group.assign_students', 'group.save', 'task.create', 'task.update',
  'task.restore', 'submission.propose', 'correction.set_due', 'duty.set', 'product.save', 'product.retire',
  'job.save', 'job.retire', 'job.set_assignees', 'rule.save', 'rule.retire', 'announcement.save',
  'seating.save', 'setting.set', 'comment.save', 'comment.apply_generated', 'op.undo', 'batch.undo',
  'schedule.correction_overdue',
])

function memberResult(member, supported, pointChanges) {
  const { is_new, status, item, undo_id, undo_batch, batch_undo_id, basis_changed, inactive } = member
  if (!is_new) return 'replayed'
  if (status !== 'committed' || item?.undo_op_id === null) return 'not_committed'
  if (pointChanges.length) return 'changed'
  if (item?.code === 'ALREADY_UNDONE') return 'previously_undone'
  if (undo_id) return batch_undo_id && undo_batch !== batch_undo_id ? 'previously_undone' : 'undone'
  if (item?.code === 'NOT_UNDOABLE' && correctableTypes.has(member.type)) return 'correctable'
  if (item?.code === 'UNDO_CONFLICT' || basis_changed) return 'changed'
  if (inactive || item || !supported) return 'unavailable'
  return 'committed'
}

function projectMember(member) {
  const { op_id, type, is_new, status, payload, student, task_title, current_status, changes, amount } = member
  const supported = summaryTypes.has(type)
  const point_changes = member.point_changes.map(warning => ({
    original_amount: warning.original_amount, amount: warning.amount, current_amount: warning.current_amount,
  }))
  const result = memberResult(member, supported, point_changes)
  const can_undo = supported && is_new && status === 'committed' && !member.undo_id && !member.inactive &&
    !member.basis_changed && member.item?.undo_op_id !== null && member.item?.code !== 'NOT_UNDOABLE' &&
    member.item?.code !== 'UNDO_CONFLICT'
  const base = { op_id, type, is_new, committed: is_new && status === 'committed', result, can_undo }
  if (!supported) return base
  return {
    ...base, student, task_title, task_id: payload.task_id ?? null, status: payload.status ?? null,
    current_status: member.item?.current?.value?.status ?? current_status,
    amount: amount ?? payload.amount ?? null, point_changes,
    transaction_id: member.transaction_id, basis_rev: member.basis_rev,
    changes: (changes ?? []).map(({ entity, key, prev_rev, rev }) => ({ entity, key, prev_rev, rev })),
  }
}

export async function queryAgentBatches(client, classId, readTime) {
  const { rows } = await client.query(`
    WITH batches AS (
      SELECT call.*, EXISTS (
        SELECT 1 FROM ppt.confirmations AS held
        WHERE held.class_id = call.class_id AND held.batch_id = call.call_id
          AND held.kind = 'agent_held' AND held.status = 'pending'
      ) AS pending_held
      FROM ppt.agent_calls AS call
      WHERE call.class_id = $1
    ), visible_batches AS (
      SELECT * FROM batches
      WHERE pending_held OR created_at BETWEEN $2::timestamptz - interval '7 days' AND $2::timestamptz
    ), members AS (
      SELECT call.call_id, call.class_id, op.committed_at,
        CASE WHEN jsonb_typeof(op.payload->'student_id') = 'string' THEN op.type
             WHEN op.type = 'op.undo' THEN original.type ELSE op.type END AS type,
        CASE WHEN jsonb_typeof(op.payload->'student_id') = 'string' THEN op.payload
             WHEN op.type = 'op.undo' THEN original.payload ELSE op.payload END AS payload
      FROM visible_batches AS call
      CROSS JOIN LATERAL jsonb_array_elements(call.entries) AS saved(entry)
      JOIN ppt.operations AS op ON op.class_id = call.class_id AND op.op_id = entry->>'op_id'
        AND op.status = 'committed'
      LEFT JOIN ppt.operations AS original ON original.class_id = op.class_id AND op.type = 'op.undo'
        AND original.op_id = op.payload->>'target_op_id' AND original.actor_kind = 'agent'
        AND original.actor_id = 'agent' AND original.type <> 'op.undo'
      WHERE entry->'is_new' = 'true'::jsonb
    ), counts AS (
      SELECT member.call_id, count(*)::int AS op_count, max(member.committed_at) AS committed_at,
             array_agg(DISTINCT student.seat_number ORDER BY student.seat_number)
               FILTER (WHERE student.seat_number IS NOT NULL) AS seats
      FROM members AS member
      LEFT JOIN ppt.corrections AS correction
        ON correction.class_id = member.class_id AND member.type = 'correction.mark_returned'
        AND correction.correction_id = member.payload->>'correction_id'
      LEFT JOIN ppt.students AS student ON student.class_id = member.class_id AND student.student_id = CASE
        WHEN jsonb_typeof(member.payload->'student_id') = 'string' THEN member.payload->>'student_id'
        ELSE correction.student_id END
      GROUP BY member.call_id
    )
    SELECT call.call_id AS batch_id, to_jsonb(call.created_at) AS created_at, call.note,
           coalesce(counts.op_count, 0) AS op_count, coalesce(counts.seats, '{}') AS seats,
           call.pending_held, CASE WHEN call.pending_held THEN call.held_inputs END AS held_ops,
           to_jsonb(coalesce(counts.committed_at, call.created_at)) AS effective_at,
           batch_undo.op_id IS NOT NULL AS undone,
           detail.members
    FROM visible_batches AS call
    LEFT JOIN counts USING (call_id)
    LEFT JOIN ppt.operations AS batch_undo ON batch_undo.class_id = call.class_id
      AND batch_undo.type = 'batch.undo' AND batch_undo.status = 'committed'
      AND batch_undo.payload->>'batch_id' = call.call_id
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'op_id', entry->>'op_id', 'is_new', coalesce(entry->'is_new' = 'true'::jsonb, false),
        'type', op.type, 'status', op.status, 'payload', op.payload,
        'student', CASE WHEN student.student_id IS NOT NULL THEN jsonb_build_object(
          'id', student.student_id, 'seat', student.seat_number, 'name', student.name
        ) END,
        'task_title', task.title, 'current_status', submission.status, 'basis_rev', submission.basis_rev,
        'transaction_id', transaction.transaction_id,
        'changes', op.receipt->'changes', 'amount', transaction.amount, 'item', undo_item.item,
        'undo_id', undo.op_id, 'undo_batch', undo.batch_id, 'batch_undo_id', batch_undo.op_id,
        'inactive', op.type = 'submission.set_status' AND op.receipt->'result'->'noop' <> 'true'::jsonb
          AND (task.voided OR student.enrollment_status IN ('transferred', 'archived')),
        'basis_changed', op.type = 'submission.set_status' AND op.receipt->'result'->'noop' <> 'true'::jsonb
          AND submission.basis_rev IS DISTINCT FROM (submission_change.change->>'rev')::integer,
        'point_changes', coalesce(warnings.items, '[]'::jsonb)
      ) ORDER BY position), '[]'::jsonb) AS members
      FROM jsonb_array_elements(call.entries) WITH ORDINALITY AS saved(entry, position)
      LEFT JOIN ppt.operations AS op ON op.class_id = call.class_id AND op.op_id = entry->>'op_id'
      LEFT JOIN ppt.students AS student ON student.class_id = call.class_id
        AND student.student_id = op.payload->>'student_id'
      LEFT JOIN ppt.tasks AS task ON task.class_id = call.class_id AND task.task_id = op.payload->>'task_id'
      LEFT JOIN ppt.submissions AS submission ON submission.class_id = call.class_id
        AND submission.task_id = task.task_id AND submission.student_id = student.student_id
      LEFT JOIN ppt.transactions AS transaction ON transaction.class_id = call.class_id
        AND transaction.transaction_id = op.receipt->'result'->'transactions'->>0
      LEFT JOIN ppt.operations AS undo ON undo.class_id = call.class_id AND undo.type = 'op.undo'
        AND undo.status = 'committed' AND undo.payload->>'target_op_id' = op.op_id
      LEFT JOIN LATERAL (
        SELECT change FROM jsonb_array_elements(op.receipt->'changes') AS changes(change)
        WHERE change->>'entity' = 'submission'
      ) AS submission_change ON op.type = 'submission.set_status'
      LEFT JOIN LATERAL (
        SELECT item FROM jsonb_array_elements(batch_undo.receipt->'result'->'items') AS items(item)
        WHERE item->>'target_op_id' = op.op_id
      ) AS undo_item ON entry->'is_new' = 'true'::jsonb
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(warning || jsonb_build_object('current_amount',
          root.amount + coalesce((
            SELECT sum(child.amount) FROM ppt.transactions AS child
            WHERE child.class_id = root.class_id AND child.root_transaction_id = root.transaction_id
              AND child.kind IN ('correction', 'reversal')
          ), 0)) ORDER BY position) AS items
        FROM jsonb_array_elements(CASE WHEN undo.batch_id = batch_undo.op_id
          THEN batch_undo.receipt->'warnings' ELSE undo.receipt->'warnings' END)
          WITH ORDINALITY AS entries(warning, position)
        LEFT JOIN ppt.transactions AS root ON root.class_id = call.class_id
          AND root.transaction_id = warning->>'transaction_id'
        WHERE warning->>'code' = 'UNDO_EFFECT_MANUALLY_CHANGED'
          AND (warning->>'target_op_id' = op.op_id OR undo.batch_id IS DISTINCT FROM batch_undo.op_id
            OR batch_undo.op_id IS NULL)
      ) AS warnings ON true
    ) AS detail
    ORDER BY coalesce(counts.committed_at, call.created_at) DESC, call.call_id COLLATE "C"
  `, [classId, readTime])
  return rows.map(row => ({ ...row, members: row.members.map(projectMember) }))
}
