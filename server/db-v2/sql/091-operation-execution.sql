-- Existing databases keep the earlier overloads after the signature change.
DROP FUNCTION IF EXISTS ppt.execute_claimed_operation(jsonb, jsonb, timestamptz, boolean, boolean);
DROP FUNCTION IF EXISTS ppt.submit_locked_operation(jsonb, jsonb, boolean, boolean);

CREATE OR REPLACE FUNCTION ppt.mcp_operation_registry()
RETURNS TABLE (type text, bypass_role boolean)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  VALUES ('submission.set_status', false), ('points.adjust', true), ('points.apply_rule', false),
         ('op.undo', false), ('batch.undo', true),
         ('task.create', true), ('task.update', true), ('task.void', true), ('task.restore', true),
         ('correction.require', false), ('correction.mark_returned', false), ('correction.confirm', true),
         ('correction.redo', true), ('correction.cancel', true), ('correction.set_due', true),
         ('tx.correct', true), ('shop.purchase', true), ('inventory.use', true),
         ('product.save', true), ('product.retire', true),
         ('class.update_info', true), ('class.set_status', true), ('student.add', true),
         ('student.update_profile', true), ('student.set_enrollment', true), ('student.set_exempt_rules', true),
         ('student.set_exempt_subjects', true), ('group.assign_students', true), ('group.save', true), ('announcement.save', true),
         ('announcement.remove', true), ('seating.save', true),
         ('payroll.run', true), ('duty.set', true), ('duty.pay', true),
         ('job.save', true), ('job.retire', true), ('job.set_assignees', true),
         ('rule.save', true), ('rule.retire', true), ('setting.set', true),
         ('comment.save', true), ('comment.set_lock', true), ('comment_assessment.save', true);
$$;

CREATE OR REPLACE FUNCTION ppt.mcp_operation_allowed(p_type text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM mcp_operation_registry() WHERE type = p_type);
$$;

CREATE OR REPLACE FUNCTION ppt.execute_claimed_operation(
  p_op jsonb, p_actor jsonb, p_time timestamptz, p_mcp boolean, p_rule_repeated boolean, p_same_call_target boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  outcome operation_outcome;
  seq bigint;
  rejection_code text;
  rejection_detail text;
  receipt jsonb;
  bypass_role boolean := false;
  prior_comment comments;
  payload jsonb := p_op->'payload';
BEGIN
  BEGIN
    -- Steps 4 and 5: apply role checks before operation input and target checks.
    IF p_mcp THEN
      SELECT registry.bypass_role INTO bypass_role
      FROM mcp_operation_registry() AS registry WHERE registry.type = p_op->>'type';
      IF NOT FOUND OR (p_op->>'type' = 'setting.set' AND p_op->'payload'->>'key' = 'agentLimits') THEN
        PERFORM reject_operation('FORBIDDEN_ROLE');
      END IF;
    END IF;
    IF NOT bypass_role THEN
      PERFORM check_operation_role(p_op->'type', p_actor);
    END IF;
    IF p_mcp AND p_same_call_target THEN
      PERFORM reject_operation('NOT_FOUND');
    END IF;
    IF p_mcp AND p_op->>'type' = 'batch.undo' AND EXISTS (
      SELECT 1 FROM confirmations
      WHERE class_id = p_op->>'class_id' AND batch_id = p_op->'payload'->>'batch_id'
        AND kind = 'agent_held' AND status = 'pending'
    ) THEN
      PERFORM validate_batch_undo_payload(p_op->'payload');
      PERFORM reject_operation('NOT_UNDOABLE');
    END IF;
    PERFORM check_operation_input_and_target(p_op, p_actor);

    IF p_mcp AND p_op->>'type' = 'points.apply_rule' THEN
      IF p_rule_repeated OR mcp_rule_already_applied(p_op, p_time) THEN
        PERFORM reject_operation('INVALID_TRANSITION');
      END IF;
    END IF;
    IF p_mcp AND p_op->>'type' = 'comment.save' THEN
      prior_comment := find_comment(p_op);
      IF (prior_comment.locked_comment = 'true'::jsonb AND payload ? 'comment'
          AND payload->>'comment' IS DISTINCT FROM prior_comment.comment)
        OR (prior_comment.locked_motto = 'true'::jsonb AND payload ? 'motto'
          AND payload->>'motto' IS DISTINCT FROM prior_comment.motto) THEN
        PERFORM reject_operation('COMMENT_LOCKED');
      END IF;
    END IF;

    -- Step 6: apply and advance the sequence within this subtransaction.
    IF p_mcp AND p_op->>'type' = 'batch.undo' THEN
      outcome := apply_batch_undo_operation(p_op, p_actor, p_time, true);
    ELSE
      outcome := apply_operation(p_op, p_actor, p_time);
    END IF;
    IF p_mcp AND p_op->>'type' = 'task.create' THEN
      -- The first change is the task; subsequent changes describe its submissions.
      outcome.changes := jsonb_set(outcome.changes, '{0,value,assignee_ids}',
        coalesce(p_op->'payload'->'assignee_ids', 'null'::jsonb));
    ELSIF p_mcp AND p_op->>'type' IN ('submission.set_status', 'op.undo') THEN
      outcome.result := outcome.result || (
        SELECT jsonb_build_object('cancelled_proposal_count', count(*))
        FROM jsonb_array_elements(outcome.changes) AS entries(change)
        WHERE change->>'entity' = 'confirmation' AND change->'value'->>'status' = 'superseded'
      );
    END IF;
    seq := advance_class_sequence(p_op->>'class_id');
    receipt := operation_receipt(
      p_op->>'op_id', 'committed', 'OK', seq, p_time,
      outcome.result, outcome.changes, outcome.warnings
    );
  EXCEPTION WHEN SQLSTATE 'P604R' THEN
    GET STACKED DIAGNOSTICS rejection_code = MESSAGE_TEXT, rejection_detail = PG_EXCEPTION_DETAIL;
    IF p_mcp AND p_op->>'type' = 'points.adjust' AND rejection_code = 'NOT_FOUND' THEN
      rejection_code := 'SCOPE_FORBIDDEN';
    END IF;
    receipt := operation_receipt(
      p_op->>'op_id', 'rejected', rejection_code::operation_code,
      p_current => nullif(rejection_detail, '')::jsonb
    );
  END;
  IF p_actor->>'kind' = 'agent' THEN
    RETURN mask_receipt_actor_ids(receipt);
  END IF;
  RETURN receipt;
END;
$$;

-- The caller has validated the envelope and holds the authorized class lock.
CREATE OR REPLACE FUNCTION ppt.submit_locked_operation(
  p_op jsonb, p_actor jsonb, p_mcp boolean, p_rule_repeated boolean, p_same_call_target boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  op_time timestamptz := clock_timestamp();
  content_hash bytea := operation_content_hash(p_op);
  receipt jsonb;
BEGIN
  -- Step 3: claim the globally unique operation ID, or resolve the existing claim.
  IF NOT claim_operation(p_op, p_actor, content_hash, op_time) THEN
    RETURN resolve_operation_conflict(p_op, p_actor, content_hash);
  END IF;

  receipt := execute_claimed_operation(p_op, p_actor, op_time, p_mcp, p_rule_repeated, p_same_call_target);

  -- Step 7: save the receipt. The caller retains both the lock and transaction.
  PERFORM save_operation_receipt(receipt);
  RETURN receipt;
END;
$$;

CREATE OR REPLACE FUNCTION ppt.execute_claimed_operation(p_op jsonb, p_actor jsonb, p_time timestamptz)
RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT execute_claimed_operation(p_op, p_actor, p_time, false, false, false);
$$;

CREATE OR REPLACE FUNCTION ppt.submit_locked_operation(p_op jsonb, p_actor jsonb)
RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT submit_locked_operation(p_op, p_actor, false, false, false);
$$;
