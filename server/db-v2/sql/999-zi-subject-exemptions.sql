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
    valid_setting_array(p_value, 'string') AND p_value <> '[]'::jsonb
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

COMMIT;
