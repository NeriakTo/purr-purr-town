DO $migration$
BEGIN
CREATE TABLE IF NOT EXISTS ppt.comment_assessments (
  class_id text NOT NULL,
  student_id text NOT NULL,
  semester text NOT NULL CHECK (semester COLLATE "C" ~ '^[0-9]{2,3}-[12]$'),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
  rev integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  last_op_id text NOT NULL,
  PRIMARY KEY (class_id, student_id, semester),
  FOREIGN KEY (class_id, student_id) REFERENCES ppt.students (class_id, student_id)
);

CREATE OR REPLACE FUNCTION ppt.find_comment_assessment(p_op jsonb)
RETURNS ppt.comment_assessments
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT * FROM comment_assessments
  WHERE class_id = p_op->>'class_id' AND student_id = p_op->'payload'->>'student_id'
    AND semester = p_op->'payload'->>'semester';
$fn$;

CREATE OR REPLACE FUNCTION ppt.check_comment_assessment(p_op jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  payload jsonb := p_op->'payload';
  fields jsonb;
  previous comment_assessments;
BEGIN
  IF NOT is_json_object(payload) OR NOT coalesce(valid_comment_target(payload), false) THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
  fields := payload - ARRAY['student_id', 'semester'];
  IF fields = '{}'::jsonb OR EXISTS (
    SELECT 1 FROM jsonb_each(fields) AS field(key, value)
    WHERE jsonb_typeof(value) <> 'string' OR NOT CASE
      WHEN key COLLATE "C" ~ '^(respect|cleanliness|order|courtesy|environment)_[1-5]$'
        THEN value #>> '{}' IN ('', '完全符合', '大部分符合', '部分符合', '待改進')
      ELSE key = ANY (ARRAY[
        'respect_suggestion', 'cleanliness_suggestion', 'order_suggestion', 'courtesy_suggestion', 'environment_suggestion',
        'group_activity', 'school_service', 'community_service', 'school_performance', 'external_performance'
      ])
    END
  ) THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
  PERFORM require_student(p_op->>'class_id', payload->>'student_id');

  previous := find_comment_assessment(p_op);
  PERFORM require_version_condition(
    p_op, 'comment_assessment', comment_key(payload), previous.rev, previous.last_op_id,
    previous.fields, previous.rev IS NULL
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION ppt.apply_comment_assessment(p_op jsonb)
RETURNS ppt.operation_outcome
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  payload jsonb := p_op->'payload';
  previous comment_assessments := find_comment_assessment(p_op);
  patch jsonb := comment_changed_fields(previous.fields, payload - ARRAY['student_id', 'semester']);
  prior_patch jsonb;
  target comment_assessments;
BEGIN
  IF previous.rev IS NULL THEN
    INSERT INTO comment_assessments (class_id, student_id, semester, fields, last_op_id)
    VALUES (p_op->>'class_id', payload->>'student_id', payload->>'semester', patch, p_op->>'op_id')
    RETURNING * INTO STRICT target;
  ELSIF patch = '{}'::jsonb THEN
    target := previous;
    prior_patch := '{}'::jsonb;
  ELSE
    SELECT coalesce(jsonb_object_agg(field.key, field.value), '{}'::jsonb)
      INTO prior_patch FROM jsonb_each(previous.fields) AS field WHERE patch ? field.key;
    UPDATE comment_assessments
    SET fields = previous.fields || patch, rev = previous.rev + 1, last_op_id = p_op->>'op_id'
    WHERE class_id = previous.class_id AND student_id = previous.student_id AND semester = previous.semester
    RETURNING * INTO STRICT target;
  END IF;

  RETURN (
    operation_result(p_noop => patch = '{}'::jsonb),
    jsonb_build_array(entity_change('comment_assessment', comment_key(payload), coalesce(previous.rev, 0),
      target.rev, target.last_op_id, prior_patch, patch)),
    '[]'::jsonb
  )::operation_outcome;
END;
$fn$;

-- 保留既有分派給原操作，增量安裝與新安裝沿同一個提交入口。
IF to_regprocedure('ppt.operation_definition_before_assessment(jsonb)') IS NULL THEN
  ALTER FUNCTION ppt.operation_definition(jsonb) RENAME TO operation_definition_before_assessment;
  ALTER FUNCTION ppt.check_operation_input_and_target(jsonb, jsonb) RENAME TO check_operation_before_assessment;
  ALTER FUNCTION ppt.apply_operation(jsonb, jsonb, timestamptz) RENAME TO apply_operation_before_assessment;
  ALTER FUNCTION ppt.valid_setting_value(text, jsonb) RENAME TO valid_setting_value_before_assessment;
END IF;

CREATE OR REPLACE FUNCTION ppt.operation_definition(p_type jsonb)
RETURNS TABLE (roles text[], expect_mode text)
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT ARRAY['teacher'], 'required'::text WHERE p_type = '"comment_assessment.save"'::jsonb
  UNION ALL
  SELECT * FROM operation_definition_before_assessment(p_type)
  WHERE p_type IS DISTINCT FROM '"comment_assessment.save"'::jsonb;
$fn$;

CREATE OR REPLACE FUNCTION ppt.check_operation_input_and_target(p_op jsonb, p_actor jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
BEGIN
  IF p_op->>'type' = 'comment_assessment.save' THEN
    IF EXISTS (SELECT 1 FROM classes WHERE class_id = p_op->>'class_id' AND status = 'archived') THEN
      PERFORM reject_operation('CLASS_ARCHIVED');
    END IF;
    PERFORM validate_operation_expect(p_op);
    PERFORM check_comment_assessment(p_op);
  ELSE
    PERFORM check_operation_before_assessment(p_op, p_actor);
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION ppt.apply_operation(p_op jsonb, p_actor jsonb, p_time timestamptz)
RETURNS ppt.operation_outcome
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
BEGIN
  IF p_op->>'type' = 'comment_assessment.save' THEN
    RETURN apply_comment_assessment(p_op);
  END IF;
  RETURN apply_operation_before_assessment(p_op, p_actor, p_time);
END;
$fn$;

CREATE OR REPLACE FUNCTION ppt.valid_setting_value(p_key text, p_value jsonb)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT CASE WHEN p_key = 'schoolCommentClass' THEN
    has_only_keys(p_value, ARRAY['grade', 'classNum']) AND p_value ?& ARRAY['grade', 'classNum']
      AND (p_value->'grade' = 'null'::jsonb OR is_bounded_integer(p_value->'grade', 1, 6))
      AND (p_value->'classNum' = 'null'::jsonb OR is_bounded_integer(p_value->'classNum', 1, 30))
  ELSE valid_setting_value_before_assessment(p_key, p_value)
  END;
$fn$;

REVOKE ALL ON ppt.comment_assessments FROM PUBLIC, ppt_web, ppt_backup, ppt_agent;
GRANT SELECT ON ppt.comment_assessments TO ppt_web, ppt_backup;
REVOKE ALL ON FUNCTION
  ppt.find_comment_assessment(jsonb), ppt.check_comment_assessment(jsonb), ppt.apply_comment_assessment(jsonb),
  ppt.operation_definition(jsonb), ppt.check_operation_input_and_target(jsonb, jsonb),
  ppt.apply_operation(jsonb, jsonb, timestamptz), ppt.valid_setting_value(text, jsonb)
  FROM PUBLIC, ppt_web, ppt_backup, ppt_agent;
END;
$migration$;
