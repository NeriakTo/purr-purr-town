CREATE OR REPLACE FUNCTION ppt.mcp_can_undo_member(p_class_id text, p_op_id text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  actor jsonb := agent_actor();
  request jsonb := jsonb_build_object(
    'type', 'op.undo', 'class_id', p_class_id, 'payload', jsonb_build_object('target_op_id', p_op_id)
  );
BEGIN
  PERFORM check_operation_input_and_target(request, actor);
  RETURN true;
EXCEPTION WHEN SQLSTATE 'P604R' THEN
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION ppt.mcp_can_undo_member(text, text) FROM PUBLIC, ppt_web, ppt_agent, ppt_backup;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_agent_batches(
  p_token_hash text, p_class_id text, p_after_time text, p_after_batch_id text, p_limit integer
)
RETURNS TABLE (batch_id text, effective_at text, op_count integer, undone boolean, pending_held boolean, members jsonb)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    WITH batches AS (
      SELECT call.call_id, call.entries, totals.op_count, coalesce(totals.last_committed, call.created_at) AS effective,
        EXISTS (
          SELECT 1 FROM confirmations AS held
          WHERE held.class_id = p_class_id AND held.batch_id = call.call_id
            AND held.kind = 'agent_held' AND held.status = 'pending'
        ) AS pending
      FROM agent_calls AS call
      CROSS JOIN LATERAL (
        SELECT count(*)::integer AS op_count, max(op.committed_at) AS last_committed
        FROM agent_batch_members(call) AS member
        JOIN operations AS op ON op.class_id = p_class_id AND op.op_id = member.op_id
        WHERE op.status = 'committed'
      ) AS totals
      WHERE call.class_id = p_class_id
    ), selected AS (
      SELECT b.* FROM batches AS b
      WHERE (b.pending OR b.effective BETWEEN statement_timestamp() - interval '7 days' AND statement_timestamp())
        AND (p_after_batch_id IS NULL OR b.effective < p_after_time::timestamptz
          OR (b.effective = p_after_time::timestamptz AND b.call_id COLLATE "C" > p_after_batch_id COLLATE "C"))
      ORDER BY b.effective DESC, b.call_id COLLATE "C"
      LIMIT p_limit
    )
    SELECT b.call_id, to_jsonb(b.effective) #>> '{}', b.op_count,
      EXISTS (
        SELECT 1 FROM operations AS reversal WHERE reversal.class_id = p_class_id
          AND reversal.type = 'batch.undo' AND reversal.status = 'committed'
          AND reversal.payload->>'batch_id' = b.call_id
      ),
      b.pending, detail.members
    FROM selected AS b
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_agg(
        jsonb_build_object(
          'op_id', entry->>'op_id', 'type', op.type, 'status', coalesce(op.status, 'retry'),
          'code', CASE WHEN op.op_id IS NULL THEN 'OP_ID_REUSED' ELSE op.code::text END,
          'can_undo', CASE WHEN entry->'is_new' = 'true'::jsonb AND op.status = 'committed'
            THEN mcp_can_undo_member(p_class_id, op.op_id) ELSE false END
        ) || CASE op.type
          WHEN 'submission.set_status' THEN jsonb_build_object(
            'student_id', fields.student_id,
            'task_id', CASE WHEN jsonb_typeof(op.payload->'task_id') = 'string' THEN op.payload->'task_id' END,
            'status_value', CASE WHEN op.payload->>'status' = ANY(enum_range(NULL::submission_status)::text[])
              THEN op.payload->'status' END)
          WHEN 'points.adjust' THEN jsonb_build_object('student_id', fields.student_id,
            'amount', CASE WHEN jsonb_typeof(op.payload->'amount') = 'number' THEN op.payload->'amount' END)
          WHEN 'points.apply_rule' THEN jsonb_build_object('student_id', fields.student_id,
            'rule_id', CASE WHEN jsonb_typeof(op.payload->'rule_id') = 'string' THEN op.payload->'rule_id' END)
          WHEN 'task.void' THEN CASE WHEN op.status = 'committed' THEN jsonb_build_object(
            'result', mcp_task_void_result(op.receipt->'changes')) ELSE '{}'::jsonb END
          WHEN 'op.undo' THEN jsonb_build_object('target_op_id',
            CASE WHEN jsonb_typeof(op.payload->'target_op_id') = 'string' THEN op.payload->'target_op_id' END)
          WHEN 'batch.undo' THEN jsonb_build_object('target_batch_id',
            CASE WHEN jsonb_typeof(op.payload->'batch_id') = 'string' THEN op.payload->'batch_id' END)
          WHEN 'tx.correct' THEN jsonb_build_object('transaction_id',
            CASE WHEN jsonb_typeof(op.payload->'transaction_id') = 'string' THEN op.payload->'transaction_id' END)
          WHEN 'shop.purchase' THEN jsonb_build_object(
            'student_id', fields.student_id, 'product_id', fields.product_id, 'item_id', fields.item_id)
          WHEN 'inventory.use' THEN jsonb_build_object('item_id', fields.item_id)
          WHEN 'product.save' THEN jsonb_build_object('product_id', fields.product_id)
          WHEN 'product.retire' THEN jsonb_build_object('product_id', fields.product_id)
          WHEN 'class.set_status' THEN jsonb_strip_nulls(jsonb_build_object(
            'status_value', CASE WHEN op.payload->>'status' IN ('active', 'archived') THEN op.payload->'status' END))
          WHEN 'student.add' THEN jsonb_strip_nulls(jsonb_build_object('student_id', fields.student_id))
          WHEN 'student.update_profile' THEN jsonb_strip_nulls(jsonb_build_object('student_id', fields.student_id))
          WHEN 'student.set_exempt_subjects' THEN jsonb_strip_nulls(jsonb_build_object('student_id', fields.student_id))
          WHEN 'student.set_exempt_rules' THEN jsonb_strip_nulls(jsonb_build_object('student_id', fields.student_id))
          WHEN 'student.set_enrollment' THEN jsonb_strip_nulls(jsonb_build_object(
            'student_id', fields.student_id,
            'enrollment_status', CASE WHEN op.payload->>'enrollment_status' IN (
              'enrolled', 'home_study', 'transferred', 'archived'
            ) THEN op.payload->'enrollment_status' END))
          WHEN 'group.assign_students' THEN CASE WHEN jsonb_typeof(op.payload->'items') = 'array' THEN
            jsonb_build_object('student_ids', coalesce((
              SELECT jsonb_agg(value->'student_id' ORDER BY ordinal)
              FROM jsonb_array_elements(op.payload->'items') WITH ORDINALITY AS item(value, ordinal)
              WHERE jsonb_typeof(value->'student_id') = 'string'
            ), '[]'::jsonb)) ELSE '{}'::jsonb END
          WHEN 'group.save' THEN jsonb_strip_nulls(jsonb_build_object('group_key', fields.group_key))
          WHEN 'announcement.save' THEN jsonb_strip_nulls(jsonb_build_object('announcement_id', fields.announcement_id))
          WHEN 'announcement.remove' THEN jsonb_strip_nulls(jsonb_build_object('announcement_id', fields.announcement_id))
          WHEN 'rule.save' THEN jsonb_strip_nulls(jsonb_build_object('rule_id', fields.rule_id))
          WHEN 'rule.retire' THEN jsonb_strip_nulls(jsonb_build_object('rule_id', fields.rule_id))
          WHEN 'job.save' THEN jsonb_strip_nulls(jsonb_build_object('job_id', fields.job_id))
          WHEN 'job.set_assignees' THEN jsonb_strip_nulls(jsonb_build_object('job_id', fields.job_id))
          WHEN 'job.retire' THEN jsonb_strip_nulls(jsonb_build_object('job_id', fields.job_id,
            'duty_job_cleared', CASE WHEN op.status = 'committed' THEN EXISTS (
              SELECT 1 FROM jsonb_array_elements(op.receipt->'changes') AS item(change)
              WHERE change->>'entity' = 'setting' AND change->'key'->>'key' = 'dutyJobId'
            ) END))
          WHEN 'duty.set' THEN jsonb_strip_nulls(jsonb_build_object('date', fields.duty_date))
          WHEN 'duty.pay' THEN jsonb_strip_nulls(jsonb_build_object('date', fields.duty_date))
          WHEN 'payroll.run' THEN jsonb_strip_nulls(jsonb_build_object(
            'job_ids', CASE WHEN jsonb_typeof(op.payload->'job_ids') = 'array' THEN coalesce((
              SELECT jsonb_agg(value ORDER BY ordinal)
              FROM jsonb_array_elements(op.payload->'job_ids') WITH ORDINALITY AS item(value, ordinal)
              WHERE jsonb_typeof(value) = 'string'
            ), '[]'::jsonb) END,
            'pay_date', CASE WHEN jsonb_typeof(op.payload->'pay_date') = 'string' THEN op.payload->'pay_date' END))
          WHEN 'setting.set' THEN jsonb_strip_nulls(jsonb_build_object(
            'key', CASE WHEN jsonb_typeof(op.payload->'key') = 'string' THEN op.payload->'key' END))
          WHEN 'comment.save' THEN fields.comment_target
          WHEN 'comment.set_lock' THEN fields.comment_target
          WHEN 'comment_assessment.save' THEN fields.comment_target
          ELSE '{}'::jsonb
        END || CASE WHEN op.status = 'committed' AND op.type IN ('payroll.run', 'duty.pay') THEN
          jsonb_build_object('paid_amounts', coalesce((
            SELECT jsonb_agg(jsonb_build_object('student_id', change->'key'->>'student_id', 'amount', amount)
              ORDER BY ordinal) FILTER (WHERE amount <> 0)
            FROM jsonb_array_elements(op.receipt->'changes') WITH ORDINALITY AS item(change, ordinal)
            CROSS JOIN LATERAL (SELECT CASE WHEN change->>'entity' = 'account' THEN
              (change->'value'->>'balance')::numeric - (change->'prev_value'->>'balance')::numeric END AS amount) AS delta
          ), '[]'::jsonb))
          ELSE '{}'::jsonb
        END ORDER BY position
      ), '[]'::jsonb) AS members
      FROM jsonb_array_elements(b.entries) WITH ORDINALITY AS saved(entry, position)
      LEFT JOIN operations AS op ON op.class_id = p_class_id AND op.op_id = entry->>'op_id'
        AND op.actor_kind = 'agent' AND op.actor_id = 'agent'
        AND op.content_hash = decode(entry->>'content_hash', 'hex')
      CROSS JOIN LATERAL (
        SELECT CASE WHEN jsonb_typeof(op.payload->'student_id') = 'string' THEN op.payload->'student_id' END AS student_id,
               CASE WHEN jsonb_typeof(op.payload->'product_id') = 'string' THEN op.payload->'product_id' END AS product_id,
               CASE WHEN jsonb_typeof(op.payload->'item_id') = 'string' THEN op.payload->'item_id' END AS item_id,
               CASE WHEN jsonb_typeof(op.payload->'group_key') = 'string' THEN op.payload->'group_key' END AS group_key,
               CASE WHEN jsonb_typeof(op.payload->'announcement_id') = 'string' THEN op.payload->'announcement_id' END AS announcement_id,
               CASE WHEN jsonb_typeof(op.payload->'rule_id') = 'string' THEN op.payload->'rule_id' END AS rule_id,
               CASE WHEN jsonb_typeof(op.payload->'job_id') = 'string' THEN op.payload->'job_id' END AS job_id,
               CASE WHEN jsonb_typeof(op.payload->'date') = 'string' THEN op.payload->'date' END AS duty_date,
               jsonb_strip_nulls(jsonb_build_object(
                 'student_id', CASE WHEN jsonb_typeof(op.payload->'student_id') = 'string' THEN op.payload->'student_id' END,
                 'semester', CASE WHEN jsonb_typeof(op.payload->'semester') = 'string' THEN op.payload->'semester' END
               )) AS comment_target
      ) AS fields
    ) AS detail
    ORDER BY b.effective DESC, b.call_id COLLATE "C";
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_get_agent_batches(text, text, text, text, integer)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_get_agent_batches(text, text, text, text, integer) TO ppt_web;
