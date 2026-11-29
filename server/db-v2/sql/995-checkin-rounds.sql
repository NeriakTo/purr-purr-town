-- 新庫與既有庫共用此檔。單一 DO 語句可獨立回滾，也可納入呼叫端的交易。
DO $migration$
BEGIN
IF current_user <> 'ppt_owner' THEN
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = '點收輪次遷移需要 ppt_owner';
END IF;

CREATE TABLE ppt.checkin_rounds (
  class_id text NOT NULL,
  round_id text NOT NULL CHECK (ppt.valid_v4_op_id(round_id)),
  task_id text NOT NULL,
  v smallint NOT NULL CHECK (v = 1),
  batch_id text CHECK (batch_id IS NULL OR batch_id = round_id),
  created_by text NOT NULL,
  title text NOT NULL,
  view_date date NOT NULL,
  device_created_at text NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  registered_seq bigint GENERATED ALWAYS AS IDENTITY,
  originals jsonb NOT NULL CHECK (jsonb_typeof(originals) = 'array'),
  skipped jsonb NOT NULL CHECK (jsonb_typeof(skipped) = 'array'),
  PRIMARY KEY (class_id, round_id),
  FOREIGN KEY (class_id, task_id) REFERENCES ppt.tasks (class_id, task_id) ON DELETE CASCADE
);

CREATE INDEX checkin_rounds_latest ON ppt.checkin_rounds (class_id, task_id, registered_seq DESC);

CREATE FUNCTION ppt.valid_checkin_identity(p_row jsonb)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT coalesce(
    class_bounded_text(p_row->'student_id', 1, 512)
    AND class_bounded_text(p_row->'name', 0, 500)
    AND (p_row->'seat' = 'null'::jsonb OR is_bounded_integer(p_row->'seat', -2147483648, 2147483647)),
    false
  );
$fn$;

CREATE FUNCTION ppt.valid_checkin_round(p_round jsonb, p_batch_id jsonb)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  originals jsonb := p_round->'originals';
  skipped jsonb := p_round->'skipped';
  original_count integer;
BEGIN
  IF NOT has_only_keys(p_round, ARRAY[
      'v', 'round_id', 'task_id', 'title', 'view_date', 'device_created_at', 'originals', 'skipped'
    ])
    OR p_round->'v' IS DISTINCT FROM '1'::jsonb
    OR NOT coalesce(class_bounded_text(p_round->'task_id', 1, 512), false)
    OR NOT coalesce(class_bounded_text(p_round->'title', 1, 4096), false)
    OR NOT valid_calendar_day(p_round->'view_date')
    OR NOT coalesce(
      (p_round->>'device_created_at') COLLATE "C" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
      AND pg_input_is_valid(p_round->>'device_created_at', 'timestamptz'), false
    )
    OR jsonb_typeof(originals) IS DISTINCT FROM 'array'
    OR jsonb_typeof(skipped) IS DISTINCT FROM 'array'
    OR octet_length(convert_to(p_round::text, 'UTF8')) > 512 * 1024 THEN
    RETURN false;
  END IF;

  original_count := jsonb_array_length(originals);
  IF original_count = 0 OR original_count + jsonb_array_length(skipped) > 4096
    OR originals->0->'op_id' IS DISTINCT FROM p_round->'round_id'
    OR (original_count = 1 AND coalesce(p_batch_id, 'null'::jsonb) <> 'null'::jsonb)
    OR (original_count > 1 AND p_batch_id IS DISTINCT FROM p_round->'round_id') THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(originals) AS original(item)
    WHERE NOT coalesce(
      has_only_keys(item, ARRAY['op_id', 'student_id', 'seat', 'name', 'mark', 'automatic', 'before', 'estimated_deduction'])
      AND valid_checkin_identity(item)
      AND valid_v4_op_id(item->>'op_id')
      AND item->>'mark' IN ('on_time', 'late', 'missing', 'leave')
      AND jsonb_typeof(item->'automatic') = 'boolean'
      AND (item->'automatic' = 'false'::jsonb OR item->>'mark' = 'on_time')
      AND item->>'before' IN ('pending', 'on_time', 'late', 'missing', 'leave', 'exempt', 'makeup', 'unknown', 'unavailable')
      AND (item->'estimated_deduction' = 'null'::jsonb
        OR is_bounded_integer(item->'estimated_deduction', 0, 9007199254740991)), false
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(skipped) AS skipped_row(item)
    WHERE NOT coalesce(
      has_only_keys(item, ARRAY['student_id', 'seat', 'name', 'reason'])
      AND valid_checkin_identity(item)
      AND item->>'reason' IN ('PROPOSAL_PENDING', 'REVISION_UNVERIFIABLE', 'CHANGED_DURING_CHECKIN'), false
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(originals) AS original(item)
    GROUP BY item->>'op_id' HAVING count(*) > 1
  ) AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(originals || skipped) AS student(item)
    GROUP BY item->>'student_id' HAVING count(*) > 1
  );
END;
$fn$;

CREATE FUNCTION ppt.checkin_round_snapshot(p_round ppt.checkin_rounds)
RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT jsonb_build_object(
    'v', p_round.v, 'round_id', p_round.round_id, 'task_id', p_round.task_id,
    'title', p_round.title, 'view_date', p_round.view_date, 'device_created_at', p_round.device_created_at,
    'originals', p_round.originals, 'skipped', p_round.skipped
  );
$fn$;

CREATE FUNCTION ppt.checkin_operation_matches(p_type text, p_payload jsonb, p_task_id text, p_item jsonb)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT coalesce(
    p_type = 'submission.set_status'
    AND p_payload->'task_id' = to_jsonb(p_task_id)
    AND p_payload->'student_id' = p_item->'student_id'
    AND p_payload->'status' = p_item->'mark'
    AND coalesce(p_payload->'only_if_no_proposal', 'false'::jsonb) = p_item->'automatic',
    false
  );
$fn$;

CREATE FUNCTION ppt.submit_checkin_operation(p_op jsonb, p_actor jsonb, p_round jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  op_key text := CASE WHEN jsonb_typeof(p_op->'op_id') = 'string' THEN p_op->>'op_id' END;
  class_key text := p_op->>'class_id';
  batch_key text := p_op->>'batch_id';
  task_key text := p_round->>'task_id';
  round_key text := p_round->>'round_id';
  access_error operation_code;
  stored checkin_rounds%ROWTYPE;
  original jsonb;
  receipt jsonb;
BEGIN
  PERFORM require_read_committed();
  IF NOT valid_operation_envelope(p_op)
    OR jsonb_typeof(p_round->'round_id') IS DISTINCT FROM 'string'
    OR NOT valid_v4_op_id(round_key)
    OR (p_op ? 'batch_id' AND jsonb_typeof(p_op->'batch_id') NOT IN ('string', 'null')) THEN
    RETURN retry_receipt(op_key, 'BAD_ENVELOPE');
  END IF;

  PERFORM require_teacher_actor(p_actor);
  access_error := lock_operation_class(class_key, op_key, p_actor, p_op);
  IF access_error IS NOT NULL THEN
    RETURN retry_receipt(op_key, access_error);
  END IF;

  SELECT * INTO stored FROM checkin_rounds WHERE class_id = class_key AND round_id = round_key;
  IF FOUND THEN
    IF stored.created_by IS DISTINCT FROM p_actor->>'id'
      OR stored.batch_id IS DISTINCT FROM batch_key
      OR checkin_round_snapshot(stored) IS DISTINCT FROM p_round THEN
      RETURN retry_receipt(op_key, 'BAD_ENVELOPE');
    END IF;
  ELSIF NOT valid_checkin_round(p_round, p_op->'batch_id')
    OR NOT EXISTS (SELECT 1 FROM tasks WHERE class_id = class_key AND task_id = task_key) THEN
    RETURN retry_receipt(op_key, 'BAD_ENVELOPE');
  END IF;

  SELECT item INTO original
  FROM jsonb_array_elements(p_round->'originals') AS member(item)
  WHERE item->>'op_id' = op_key;
  IF p_op->'type' IS DISTINCT FROM '"submission.set_status"'::jsonb
    OR NOT checkin_operation_matches(p_op->>'type', p_op->'payload', task_key, original) THEN
    RETURN retry_receipt(op_key, 'BAD_ENVELOPE');
  END IF;

  receipt := submit_locked_operation(p_op, p_actor);
  IF receipt->>'status' IN ('committed', 'rejected') AND receipt->'replayed' = 'true'::jsonb
    AND NOT EXISTS (
      SELECT 1 FROM operations WHERE op_id = op_key AND batch_id IS NOT DISTINCT FROM batch_key
    ) THEN
    RETURN retry_receipt(op_key, 'OP_ID_REUSED');
  END IF;

  IF stored.round_id IS NULL AND receipt->>'status' IN ('committed', 'rejected') THEN
    -- 同班先取得同一把鎖，再配號；班級同步序號獨立於輪次登錄。
    INSERT INTO checkin_rounds (class_id, round_id, task_id, v, batch_id, created_by, title,
      view_date, device_created_at, originals, skipped)
    VALUES (class_key, round_key, task_key, 1, batch_key, p_actor->>'id', p_round->>'title',
      (p_round->>'view_date')::date, p_round->>'device_created_at', p_round->'originals', p_round->'skipped');
  END IF;
  RETURN receipt;
END;
$fn$;

CREATE FUNCTION ppt.read_checkin_round(p_class_id text, p_task_id text, p_round_id text, p_actor jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  class_sequence bigint;
  stored checkin_rounds%ROWTYPE;
  receipts jsonb;
BEGIN
  PERFORM require_teacher_actor(p_actor);
  SELECT c.class_seq INTO class_sequence
  FROM classes AS c JOIN class_ownership AS ownership USING (class_id)
  WHERE c.class_id = p_class_id AND ownership.teacher_id = p_actor->>'id';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'CLASS_FORBIDDEN');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tasks WHERE class_id = p_class_id AND task_id = p_task_id) THEN
    RETURN jsonb_build_object('error', 'NOT_FOUND');
  END IF;

  IF p_round_id IS NULL THEN
    SELECT * INTO stored FROM checkin_rounds
    WHERE class_id = p_class_id AND task_id = p_task_id
    ORDER BY registered_seq DESC LIMIT 1;
  ELSE
    SELECT * INTO stored FROM checkin_rounds
    WHERE class_id = p_class_id AND task_id = p_task_id AND round_id = p_round_id;
  END IF;
  IF stored.round_id IS NULL THEN
    RETURN jsonb_build_object('class_seq', class_sequence, 'round', NULL, 'receipts', '[]'::jsonb);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'op_id', original.op_id, 'receipt', original.receipt, 'undo_receipt', undo.receipt
  ) ORDER BY member.ordinality), '[]'::jsonb) INTO receipts
  FROM jsonb_array_elements(stored.originals) WITH ORDINALITY AS member(item, ordinality)
  JOIN operations AS original ON original.class_id = p_class_id
    AND original.op_id = member.item->>'op_id'
    AND original.actor_kind = 'teacher' AND original.actor_id = stored.created_by
    AND original.receipt IS NOT NULL
    AND (original.status = 'cancelled' OR (
      original.status IN ('committed', 'rejected') AND original.batch_id IS NOT DISTINCT FROM stored.batch_id
      AND checkin_operation_matches(original.type, original.payload, p_task_id, member.item)
    ))
  LEFT JOIN operations AS undo ON original.status = 'committed' AND undo.class_id = p_class_id
    AND undo.type = 'op.undo' AND undo.status = 'committed' AND undo.payload->>'target_op_id' = original.op_id;

  RETURN jsonb_build_object(
    'class_seq', class_sequence,
    'round', checkin_round_snapshot(stored) || jsonb_build_object(
      'created_by', stored.created_by, 'batch_id', stored.batch_id,
      'registered_at', stored.registered_at, 'registered_seq', stored.registered_seq
    ),
    'receipts', receipts
  );
END;
$fn$;

REVOKE ALL ON ppt.checkin_rounds FROM PUBLIC, ppt_agent, ppt_web, ppt_backup;
REVOKE ALL ON SEQUENCE ppt.checkin_rounds_registered_seq_seq FROM PUBLIC, ppt_agent, ppt_web, ppt_backup;
REVOKE ALL ON FUNCTION
  ppt.valid_checkin_identity(jsonb), ppt.valid_checkin_round(jsonb, jsonb),
  ppt.checkin_round_snapshot(ppt.checkin_rounds), ppt.checkin_operation_matches(text, jsonb, text, jsonb),
  ppt.submit_checkin_operation(jsonb, jsonb, jsonb), ppt.read_checkin_round(text, text, text, jsonb)
  FROM PUBLIC, ppt_agent, ppt_web, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt.submit_checkin_operation(jsonb, jsonb, jsonb),
  ppt.read_checkin_round(text, text, text, jsonb) TO ppt_web;
END;
$migration$;
