CREATE OR REPLACE FUNCTION ppt.check_correction_round_creation(p_op jsonb, p_actor jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  payload jsonb := p_op->'payload';
  class_key text := p_op->>'class_id';
  task_key text := payload->>'task_id';
  student_key text := payload->>'student_id';
BEGIN
  IF NOT has_only_keys(payload, ARRAY['correction_id', 'task_id', 'student_id', 'due_on', 'note'])
    OR NOT valid_v4_op_id(payload->>'correction_id')
    OR NOT has_nonempty_string(payload, 'task_id')
    OR NOT has_nonempty_string(payload, 'student_id')
    OR NOT valid_correction_round_date(payload->'due_on')
    OR (payload ? 'note' AND jsonb_typeof(payload->'note') NOT IN ('string', 'null'))
    OR length(payload->>'note') > 100 THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;

  PERFORM require_submission_targets(class_key, task_key, student_key, p_actor);
  IF EXISTS (
    SELECT 1 FROM students
    WHERE class_id = class_key AND student_id = student_key
      AND enrollment_status = 'home_study'
  ) THEN
    PERFORM reject_operation('INVALID_TRANSITION', jsonb_build_object('reason', 'home_study'));
  END IF;
  IF EXISTS (
    SELECT 1 FROM submissions
    WHERE class_id = class_key AND task_id = task_key AND student_id = student_key
      AND (NOT assignment_active OR status IN ('exempt', 'leave'))
  ) THEN
    PERFORM reject_operation('INVALID_TRANSITION');
  END IF;
  IF (open_correction_round(class_key, task_key, student_key)).correction_id IS NOT NULL THEN
    PERFORM reject_operation('INVALID_TRANSITION');
  END IF;
  PERFORM require_unused_correction_round_id(class_key, payload->>'correction_id');
END;
$fn$;
