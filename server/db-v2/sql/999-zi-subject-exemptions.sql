-- 新庫依序安裝，既有庫可直接重套。
BEGIN;

ALTER TABLE ppt.tasks ADD COLUMN IF NOT EXISTS subject text;
ALTER TABLE ppt.students ADD COLUMN IF NOT EXISTS exempt_subjects jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(exempt_subjects) = 'array');

DO $migration$
BEGIN
  IF to_regprocedure('ppt.valid_setting_value_before_subjects(text, jsonb)') IS NULL THEN
    ALTER FUNCTION ppt.valid_setting_value(text, jsonb) RENAME TO valid_setting_value_before_subjects;
  END IF;
END;
$migration$;

CREATE OR REPLACE FUNCTION ppt.valid_setting_value(p_key text, p_value jsonb)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT CASE WHEN p_key = 'subjects' THEN
    CASE WHEN jsonb_typeof(p_value) = 'array' THEN
      valid_setting_array(p_value, 'string') AND p_value <> '[]'::jsonb
      AND jsonb_array_length(p_value) <= 50
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_value) AS item(value)
        WHERE NOT class_bounded_text(value, 1, 50)
          OR btrim(value #>> '{}',
            U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') COLLATE "C" = ''
      )
    ELSE false END
  ELSE valid_setting_value_before_subjects(p_key, p_value)
  END;
$$;

REVOKE ALL ON FUNCTION ppt.valid_setting_value(text, jsonb) FROM PUBLIC, ppt_web, ppt_backup, ppt_agent;

CREATE OR REPLACE FUNCTION ppt.student_value(p_student ppt.students)
RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT jsonb_build_object(
    'name', p_student.name, 'seat_number', p_student.seat_number, 'avatar', p_student.avatar,
    'group_key', p_student.group_key, 'enrollment_status', p_student.enrollment_status,
    'exempt_rules', p_student.exempt_rules, 'exempt_subjects', p_student.exempt_subjects
  );
$$;

CREATE OR REPLACE FUNCTION ppt.validate_task_create(p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  IF NOT has_only_keys(
      p_payload, ARRAY['task_id', 'title', 'task_type', 'page_text', 'published_on', 'due_on', 'assignee_ids', 'subject']
    ) OR NOT valid_v4_op_id(p_payload->>'task_id')
    OR NOT (p_payload ?& ARRAY['title', 'task_type', 'due_on'])
    OR NOT valid_calendar_day(p_payload->'published_on')
    OR (p_payload ? 'subject' AND NOT class_bounded_text(p_payload->'subject', 1, 50)) THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
  PERFORM validate_task_fields(p_payload);
  IF p_payload ? 'assignee_ids' THEN
    PERFORM validate_task_assignee_list(p_payload->'assignee_ids');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION ppt.task_value(p_task ppt.tasks)
RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
SET datestyle = 'ISO, YMD'
AS $$
  SELECT jsonb_build_object(
    'title', p_task.title, 'task_type', p_task.task_type, 'page_text', p_task.page_text,
    'published_on', p_task.published_on, 'due_on', p_task.due_on, 'semester', p_task.semester, 'voided', p_task.voided
  ) || CASE WHEN p_task.subject IS NOT NULL THEN jsonb_build_object('subject', p_task.subject) ELSE '{}'::jsonb END;
$$;

CREATE OR REPLACE FUNCTION ppt.create_task_submissions(p_task ppt.tasks, p_assignees jsonb)
RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  WITH roster AS (
    SELECT student_id, seat_number, exempt_subjects FROM students
    WHERE class_id = p_task.class_id
      AND CASE WHEN p_assignees IS NULL THEN enrollment_status = 'enrolled'
               ELSE p_assignees ? student_id END
  ), created AS (
    INSERT INTO submissions (class_id, task_id, student_id, status, last_op_id)
    SELECT p_task.class_id, p_task.task_id, student_id,
      CASE WHEN p_task.subject IS NOT NULL AND exempt_subjects ? p_task.subject
        THEN 'exempt'::submission_status ELSE 'pending' END,
      p_task.last_op_id
    FROM roster
    RETURNING *
  )
  SELECT coalesce(jsonb_agg(
    submission_change(NULL, created, jsonb_build_object('task_id', created.task_id, 'student_id', created.student_id),
      p_task.last_op_id)
    ORDER BY roster.seat_number, created.student_id COLLATE "C"
  ), '[]'::jsonb)
  FROM created JOIN roster USING (student_id);
$$;

CREATE OR REPLACE FUNCTION ppt.apply_task_create(p_op jsonb)
RETURNS ppt.operation_outcome
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  payload jsonb := p_op->'payload';
  assignees jsonb := payload->'assignee_ids';
  task tasks := jsonb_populate_record(NULL::tasks, payload);
  task_change jsonb;
BEGIN
  task.class_id := p_op->>'class_id';
  task.semester := semester_at(task.published_on);
  task.last_op_id := p_op->>'op_id';
  PERFORM require_task_create_targets(task, assignees);

  INSERT INTO tasks (class_id, task_id, title, task_type, page_text, published_on, due_on, semester, last_op_id, subject)
  VALUES (task.class_id, task.task_id, task.title, task.task_type, task.page_text,
    task.published_on, task.due_on, task.semester, task.last_op_id, task.subject)
  RETURNING * INTO task;

  task_change := entity_change('task', jsonb_build_object('task_id', task.task_id),
    0, task.rev, task.last_op_id, NULL, task_value(task));
  RETURN (
    operation_result(), jsonb_build_array(task_change) || create_task_submissions(task, assignees), '[]'::jsonb
  )::operation_outcome;
END;
$$;

CREATE OR REPLACE FUNCTION ppt.validate_student_change(p_type text, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  IF NOT has_nonempty_string(p_payload, 'student_id') OR NOT coalesce(CASE p_type
    WHEN 'student.update_profile' THEN valid_student_profile(p_payload)
    WHEN 'student.set_enrollment' THEN has_only_keys(p_payload, ARRAY['student_id', 'enrollment_status'])
      AND p_payload->'enrollment_status' IN (
        '"enrolled"'::jsonb, '"home_study"'::jsonb, '"transferred"'::jsonb, '"archived"'::jsonb
      )
    WHEN 'student.set_exempt_rules' THEN has_only_keys(p_payload, ARRAY['student_id', 'rules'])
      AND valid_student_exempt_rules(p_payload->'rules')
    WHEN 'student.set_exempt_subjects' THEN has_only_keys(p_payload, ARRAY['student_id', 'subjects'])
      AND CASE WHEN jsonb_typeof(p_payload->'subjects') = 'array' THEN
        jsonb_array_length(p_payload->'subjects') <= 50 AND (
          SELECT count(DISTINCT value) = count(*) AND coalesce(bool_and(class_bounded_text(value, 1, 50)), true)
          FROM jsonb_array_elements(p_payload->'subjects') AS item(value)
        )
      ELSE false END
  END, false) THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION ppt.store_student_change(p_previous ppt.students, p_fields jsonb, p_op_id text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  old_fields jsonb;
  target students := p_previous;
BEGIN
  SELECT jsonb_object_agg(key, value) INTO old_fields
  FROM jsonb_each(student_value(p_previous))
  WHERE p_fields ? key;

  IF old_fields IS DISTINCT FROM p_fields THEN
    -- jsonb_populate_record 會以文字轉換整數欄位，先將 2.0 這類值正規化。
    IF p_fields ? 'seat_number' THEN
      p_fields := p_fields || jsonb_build_object('seat_number', (p_fields->'seat_number')::integer);
    END IF;
    target := jsonb_populate_record(p_previous, p_fields);
    UPDATE students
    SET name = target.name, seat_number = target.seat_number, avatar = target.avatar,
      group_key = target.group_key, enrollment_status = target.enrollment_status,
      exempt_rules = target.exempt_rules, exempt_subjects = target.exempt_subjects,
      rev = rev + 1, last_op_id = p_op_id
    WHERE class_id = p_previous.class_id AND student_id = p_previous.student_id
    RETURNING * INTO STRICT target;
  END IF;

  RETURN entity_change(
    'student', jsonb_build_object('student_id', p_previous.student_id), p_previous.rev, target.rev,
    target.last_op_id, old_fields, p_fields
  );
END;
$$;

CREATE OR REPLACE FUNCTION ppt.apply_student_change(p_op jsonb)
RETURNS ppt.operation_outcome
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  payload jsonb := p_op->'payload';
  previous students := require_student(p_op->>'class_id', payload->>'student_id');
  new_fields jsonb;
  change jsonb;
BEGIN
  new_fields := CASE p_op->>'type'
    WHEN 'student.set_exempt_rules' THEN jsonb_build_object('exempt_rules', payload->'rules')
    WHEN 'student.set_exempt_subjects' THEN jsonb_build_object('exempt_subjects', payload->'subjects')
    ELSE payload - 'student_id'
  END;
  change := store_student_change(previous, new_fields, p_op->>'op_id');
  RETURN (
    operation_result(p_noop => change->'prev_rev' = change->'rev'), jsonb_build_array(change), '[]'::jsonb
  )::operation_outcome;
END;
$$;

DO $migration$
BEGIN
  IF to_regprocedure('ppt.operation_definition_before_exempt_subjects(jsonb)') IS NULL THEN
    ALTER FUNCTION ppt.operation_definition(jsonb) RENAME TO operation_definition_before_exempt_subjects;
  END IF;
  IF to_regprocedure('ppt.check_operation_input_and_target_before_exempt_subjects(jsonb, jsonb)') IS NULL THEN
    ALTER FUNCTION ppt.check_operation_input_and_target(jsonb, jsonb)
      RENAME TO check_operation_input_and_target_before_exempt_subjects;
  END IF;
  IF to_regprocedure('ppt.apply_operation_before_exempt_subjects(jsonb, jsonb, timestamptz)') IS NULL THEN
    ALTER FUNCTION ppt.apply_operation(jsonb, jsonb, timestamptz) RENAME TO apply_operation_before_exempt_subjects;
  END IF;
END;
$migration$;

CREATE OR REPLACE FUNCTION ppt.operation_definition(p_type jsonb)
RETURNS TABLE (roles text[], expect_mode text)
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT ARRAY['teacher'], 'required'::text WHERE p_type = '"student.set_exempt_subjects"'::jsonb
  UNION ALL
  SELECT * FROM operation_definition_before_exempt_subjects(p_type)
  WHERE p_type IS DISTINCT FROM '"student.set_exempt_subjects"'::jsonb;
$fn$;

CREATE OR REPLACE FUNCTION ppt.check_operation_input_and_target(p_op jsonb, p_actor jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
BEGIN
  IF p_op->>'type' = 'student.set_exempt_subjects' THEN
    IF EXISTS (SELECT 1 FROM classes WHERE class_id = p_op->>'class_id' AND status = 'archived') THEN
      PERFORM reject_operation('CLASS_ARCHIVED');
    END IF;
    PERFORM validate_operation_expect(p_op);
    PERFORM check_student_change(p_op);
  ELSE
    PERFORM check_operation_input_and_target_before_exempt_subjects(p_op, p_actor);
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION ppt.apply_operation(p_op jsonb, p_actor jsonb, p_time timestamptz)
RETURNS ppt.operation_outcome
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
BEGIN
  IF p_op->>'type' = 'student.set_exempt_subjects' THEN
    RETURN apply_student_change(p_op);
  END IF;
  RETURN apply_operation_before_exempt_subjects(p_op, p_actor, p_time);
END;
$fn$;

REVOKE ALL ON FUNCTION ppt.operation_definition(jsonb),
  ppt.check_operation_input_and_target(jsonb, jsonb), ppt.apply_operation(jsonb, jsonb, timestamptz)
  FROM PUBLIC, ppt_web, ppt_agent, ppt_backup;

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

-- 沿用既有讀取入口的權杖、班級授權和分頁，補上同一班的科目資料。
CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_roster_with_subjects(
  p_token_hash text, p_class_id text, p_after_seat integer, p_after_student_id text, p_limit integer
)
RETURNS TABLE (
  student_id text, seat_number integer, name text, enrollment_status text, group_key text,
  exempt_rules jsonb, rev integer, last_op_id text, exempt_subjects jsonb
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT page.*, (SELECT st.exempt_subjects FROM students AS st
    WHERE st.class_id = p_class_id AND st.student_id = page.student_id)
  FROM ppt_agent.mcp_get_roster(p_token_hash, p_class_id, p_after_seat, p_after_student_id, p_limit) AS page
  ORDER BY page.seat_number NULLS LAST, page.student_id;
$fn$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_schoolwork_with_subject(
  p_token_hash text, p_class_id text, p_after_task_id text, p_after_student_id text,
  p_after_correction_id text, p_limit integer
)
RETURNS TABLE (
  task_id text, task_status text, due_on text, task_type text, published_on text,
  task_rev integer, task_last_op_id text, has_page_text boolean, assignee_ids jsonb,
  student_id text, status text, rev integer, last_op_id text,
  has_pending_proposal boolean, has_unresolved_legacy_effect boolean, correction jsonb,
  title text, page_text text, subject text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT page.*, (SELECT t.subject FROM tasks AS t WHERE t.class_id = p_class_id AND t.task_id = page.task_id)
  FROM ppt_agent.mcp_get_schoolwork(
    p_token_hash, p_class_id, p_after_task_id, p_after_student_id, p_after_correction_id, p_limit
  ) AS page
  ORDER BY page.task_id, coalesce(page.student_id, ''), coalesce(page.correction->>'correction_id', '');
$fn$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_get_roster_with_subjects(text, text, integer, text, integer),
  ppt_agent.mcp_get_schoolwork_with_subject(text, text, text, text, text, integer) FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_get_roster_with_subjects(text, text, integer, text, integer),
  ppt_agent.mcp_get_schoolwork_with_subject(text, text, text, text, text, integer) TO ppt_web;

COMMIT;
