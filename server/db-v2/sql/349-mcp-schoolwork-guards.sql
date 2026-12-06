CREATE OR REPLACE FUNCTION ppt.correction_has_undoable_basis(p_round ppt.corrections)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  candidate operations;
BEGIN
  FOR candidate IN
    SELECT op.* FROM operations AS op
    WHERE op.class_id = p_round.class_id AND op.status = 'committed'
      AND op.type IN ('correction.require', 'correction.mark_returned', 'correction.confirm',
        'correction.redo', 'correction.cancel')
      AND (op.payload->>'correction_id' = p_round.correction_id
        OR op.payload->>'next_correction_id' = p_round.correction_id)
      AND EXISTS (
        SELECT 1 FROM correction_round_receipt_changes(op) AS receipt
        WHERE receipt.change->'key' = correction_round_key(p_round)
          AND (receipt.change->>'rev')::integer = p_round.basis_rev
      )
      AND NOT EXISTS (
        SELECT 1 FROM operations AS undo
        WHERE undo.class_id = op.class_id AND undo.type = 'op.undo' AND undo.status = 'committed'
          AND undo.payload->>'target_op_id' = op.op_id
      )
  LOOP
    BEGIN
      -- Preserve any otherwise undoable correction, regardless of who made it.
      PERFORM check_undo_correction_round(candidate, '{"kind":"teacher"}'::jsonb);
      RETURN true;
    EXCEPTION WHEN SQLSTATE 'P604R' THEN
      CONTINUE;
    END;
  END LOOP;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION ppt.check_mcp_schoolwork_branch(p_op jsonb, p_actor jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  op_type text := p_op->>'type';
  class_key text := p_op->>'class_id';
  payload jsonb := p_op->'payload';
  task tasks;
  correction corrections;
  new_due date;
BEGIN
  CASE op_type
    WHEN 'task.update' THEN
      task := require_task(class_key, payload->>'task_id');
      PERFORM require_task_update_version(p_op, task, jsonb_build_object('task_id', task.task_id));
      IF nullif(task.page_text, '') IS NOT NULL AND (
        (payload ? 'page_text' AND nullif(payload->>'page_text', '') IS NULL)
        OR (NOT payload ? 'page_text' AND payload ?& ARRAY['title', 'task_type', 'due_on'])
      ) THEN
        PERFORM reject_operation('SCOPE_FORBIDDEN', jsonb_build_object('reason', 'clears_field'));
      END IF;
    WHEN 'task.void' THEN
      task := require_task(class_key, payload->>'task_id');
      PERFORM require_task_lifecycle_version(p_op, task, true);
      IF (payload->>'reverse_effects')::boolean THEN
        PERFORM reject_operation('SCOPE_FORBIDDEN', jsonb_build_object('reason', 'reverse_effects'));
      END IF;
      IF EXISTS (
        SELECT 1 FROM confirmations
        WHERE class_id = class_key AND task_id = task.task_id AND kind = 'leader_proposal' AND status = 'pending'
      ) THEN
        PERFORM reject_operation('SCOPE_FORBIDDEN', jsonb_build_object('reason', 'proposal_pending'));
      END IF;
    WHEN 'correction.set_due' THEN
      correction := require_correction_round(p_op, p_actor);
      new_due := (payload->>'due_on')::date;
      IF correction.due_on IS NOT NULL AND new_due IS NULL THEN
        PERFORM reject_operation('SCOPE_FORBIDDEN', jsonb_build_object('reason', 'clears_field'));
      END IF;
      IF correction.due_on IS DISTINCT FROM new_due AND correction_has_undoable_basis(correction) THEN
        PERFORM reject_operation('UNDO_CONFLICT', jsonb_build_object('reason', 'basis_advance'));
      END IF;
    ELSE NULL;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION ppt.correction_has_undoable_basis(ppt.corrections),
  ppt.check_mcp_schoolwork_branch(jsonb, jsonb)
  FROM PUBLIC, ppt_web, ppt_agent, ppt_backup;
