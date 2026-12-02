CREATE OR REPLACE FUNCTION ppt.check_correction_round_redo(p_op jsonb, p_actor jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  payload jsonb := p_op->'payload';
  target corrections;
BEGIN
  IF NOT valid_v4_op_id(payload->>'next_correction_id') OR NOT valid_correction_round_date(payload->'next_due_on') THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
  PERFORM check_open_correction_round_change(
    p_op, p_actor, ARRAY['next_correction_id', 'next_due_on'], ARRAY['returned', 'confirmed'], true
  );
  target := load_correction_round(p_op->>'class_id', payload->>'correction_id');
  IF target.status = 'confirmed' AND EXISTS (
    SELECT 1 FROM corrections c
    WHERE c.class_id = target.class_id AND c.task_id = target.task_id AND c.student_id = target.student_id
      AND (c.status IN ('required', 'returned') OR (c.round > target.round AND c.status <> 'cancelled'))
  ) THEN
    PERFORM reject_operation('INVALID_TRANSITION');
  END IF;
  PERFORM require_unused_correction_round_id(p_op->>'class_id', payload->>'next_correction_id');
END;
$$;
