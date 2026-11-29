-- 新庫與既有庫共用，沿用固定的老師讀取入口及權限。
DO $migration$
BEGIN
IF current_user <> 'ppt_owner' THEN
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = '點收復原資格遷移需要 ppt_owner';
END IF;

CREATE OR REPLACE FUNCTION ppt.round_member_undo_code(p_target ppt.operations, p_actor jsonb)
RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  change jsonb;
BEGIN
  IF p_target.op_id IS NULL THEN
    RETURN 'NOT_FOUND';
  END IF;
  IF p_target.status <> 'committed' OR p_target.receipt->>'status' IS DISTINCT FROM 'committed'
      OR p_target.receipt->>'op_id' IS DISTINCT FROM p_target.op_id
      OR p_target.receipt->'result'->'noop' IS DISTINCT FROM 'false'::jsonb
      OR jsonb_typeof(p_target.receipt->'changes') IS DISTINCT FROM 'array'
      OR jsonb_typeof(p_target.receipt->'result'->'effects_added') IS DISTINCT FROM 'array'
      OR jsonb_typeof(p_target.receipt->'result'->'effects_reversed') IS DISTINCT FROM 'array' THEN
    RETURN 'NOT_UNDOABLE';
  END IF;
  change := receipt_entity_change(p_target.receipt, 'submission');
  IF change->'key'->>'task_id' IS DISTINCT FROM p_target.payload->>'task_id'
      OR change->'key'->>'student_id' IS DISTINCT FROM p_target.payload->>'student_id'
      OR jsonb_typeof(change->'rev') IS DISTINCT FROM 'number'
      OR jsonb_typeof(change->'prev_rev') IS DISTINCT FROM 'number'
      OR change->'rev' = change->'prev_rev' THEN
    RETURN 'NOT_UNDOABLE';
  END IF;

  PERFORM check_operation_input_and_target(jsonb_build_object(
    'type', 'op.undo', 'class_id', p_target.class_id,
    'payload', jsonb_build_object('target_op_id', p_target.op_id)
  ), p_actor);
  RETURN 'OK';
EXCEPTION WHEN SQLSTATE 'P604R' THEN
  RETURN SQLERRM;
END;
$fn$;

REVOKE ALL ON FUNCTION ppt.round_member_undo_code(ppt.operations, jsonb)
FROM PUBLIC, ppt_agent, ppt_web, ppt_backup;

CREATE OR REPLACE FUNCTION ppt.read_checkin_round(p_class_id text, p_task_id text, p_round_id text, p_actor jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  class_sequence bigint;
  stored checkin_rounds%ROWTYPE;
  receipts jsonb;
  eligibility jsonb;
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
  ) ORDER BY member.ordinality) FILTER (WHERE original.op_id IS NOT NULL), '[]'::jsonb),
    jsonb_agg(jsonb_build_object(
      'op_id', member.item->>'op_id', 'code', round_member_undo_code(original, p_actor)
    ) ORDER BY member.ordinality)
  INTO receipts, eligibility
  FROM jsonb_array_elements(stored.originals) WITH ORDINALITY AS member(item, ordinality)
  LEFT JOIN operations AS original ON original.class_id = p_class_id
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
    'receipts', receipts,
    'undo_eligibility', eligibility
  );
END;
$fn$;

END;
$migration$;
