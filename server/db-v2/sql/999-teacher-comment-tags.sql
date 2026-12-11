DO $migration$
DECLARE
  current_names text[] := ARRAY[
    'operation_definition(jsonb)', 'check_operation_input_and_target(jsonb,jsonb)',
    'apply_operation(jsonb,jsonb,timestamptz)'
  ];
  assessment_names text[] := ARRAY[
    'operation_definition_before_assessment(jsonb)', 'check_operation_before_assessment(jsonb,jsonb)',
    'apply_operation_before_assessment(jsonb,jsonb,timestamptz)'
  ];
  tag_names text[] := ARRAY[
    'operation_definition_before_comment_quick_tags(jsonb)',
    'check_operation_input_and_target_before_comment_quick_tags(jsonb,jsonb)',
    'apply_operation_before_comment_quick_tags(jsonb,jsonb,timestamptz)'
  ];
  installed boolean := to_regclass('ppt.teacher_comment_tags') IS NOT NULL;
  assessment_calls text[] := ARRAY[
    'operation_definition_before_assessment(', 'check_operation_before_assessment(', 'apply_operation_before_assessment('
  ];
  current_oid regprocedure;
  tag_oid regprocedure;
  previous_oids regprocedure[];
  visited_oids regprocedure[];
  signature_suffix text;
  previous_call_pattern text;
  current_body text;
  tag_body text;
BEGIN
  FOR i IN 1..3 LOOP
    current_oid := to_regprocedure('ppt.' || current_names[i]);
    tag_oid := to_regprocedure('ppt.' || tag_names[i]);
    IF current_oid IS NULL OR to_regprocedure('ppt.' || assessment_names[i]) IS NULL
       OR installed <> (tag_oid IS NOT NULL) THEN
      RAISE EXCEPTION '共用快速標籤遷移的分派前置不完整';
    END IF;
    SELECT prosrc INTO STRICT current_body FROM pg_proc WHERE oid = current_oid;
    IF installed THEN
      signature_suffix := substring(current_names[i] FROM '\(.*$');
      previous_call_pattern := '\m(?:ppt\.)?(' || split_part(current_names[i], '(', 1)
        || '_before_[a-z0-9_]+)[[:space:]]*\(';
      visited_oids := ARRAY[]::regprocedure[];
      -- 每層只沿實際呼叫的同名舊入口往下走，避免旁路或循環通過檢查。
      WHILE current_oid <> tag_oid LOOP
        visited_oids := array_append(visited_oids, current_oid);
        SELECT array_agg(DISTINCT to_regprocedure('ppt.' || call[1] || signature_suffix))
        INTO previous_oids FROM regexp_matches(current_body, previous_call_pattern, 'g') AS call;
        IF cardinality(previous_oids) IS DISTINCT FROM 1 OR previous_oids[1] IS NULL
           OR previous_oids[1] = ANY(visited_oids) THEN
          RAISE EXCEPTION '共用快速標籤遷移的分派鏈不一致';
        END IF;
        current_oid := previous_oids[1];
        SELECT prosrc INTO STRICT current_body FROM pg_proc WHERE oid = current_oid;
      END LOOP;
      SELECT prosrc INTO STRICT tag_body FROM pg_proc WHERE oid = tag_oid;
      IF strpos(tag_body, assessment_calls[i]) = 0 THEN
        RAISE EXCEPTION '共用快速標籤遷移的分派鏈不一致';
      END IF;
    ELSIF strpos(current_body, assessment_calls[i]) = 0 THEN
      RAISE EXCEPTION '共用快速標籤遷移須先完整安裝評量';
    END IF;
  END LOOP;

  IF installed THEN
    IF to_regprocedure('ppt.valid_comment_quick_tags(jsonb)') IS NULL
       OR to_regprocedure('ppt.check_comment_quick_tags(jsonb,jsonb)') IS NULL
       OR to_regprocedure('ppt.apply_comment_quick_tags(jsonb,jsonb)') IS NULL THEN
      RAISE EXCEPTION '共用快速標籤遷移的內部函式不完整';
    END IF;
    REVOKE ALL ON ppt.teacher_comment_tags FROM PUBLIC, ppt_web, ppt_agent, ppt_backup;
    GRANT SELECT ON ppt.teacher_comment_tags TO ppt_web, ppt_backup;
    RETURN;
  END IF;
  IF to_regprocedure('ppt.valid_comment_quick_tags(jsonb)') IS NOT NULL
     OR to_regprocedure('ppt.check_comment_quick_tags(jsonb,jsonb)') IS NOT NULL
     OR to_regprocedure('ppt.apply_comment_quick_tags(jsonb,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION '共用快速標籤遷移的內部函式已存在';
  END IF;

CREATE FUNCTION ppt.valid_comment_quick_tags(p_tags jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT CASE jsonb_typeof(p_tags)
    WHEN 'null' THEN true
    WHEN 'array' THEN NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_tags) AS tag(value)
      GROUP BY value
      HAVING count(*) <> 1 OR jsonb_typeof(value) <> 'string'
        OR value #>> '{}' = ''
        OR (value #>> '{}') COLLATE "C" <> btrim(value #>> '{}',
          U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') COLLATE "C"
    )
    ELSE false
  END;
$fn$;

CREATE TABLE ppt.teacher_comment_tags (
  teacher_id text NOT NULL,
  subject text NOT NULL CHECK (subject IN (
    '一般導師', '國語文', '數學', '英語文', '藝術', '健康與體育', '自然科學', '社會', '綜合活動'
  )),
  tags jsonb NOT NULL CHECK (ppt.valid_comment_quick_tags(tags)),
  rev integer NOT NULL CHECK (rev >= 1),
  last_op_id text NOT NULL,
  PRIMARY KEY (teacher_id, subject)
);

CREATE FUNCTION ppt.check_comment_quick_tags(p_op jsonb, p_actor jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  payload jsonb := p_op->'payload';
  teacher_key text := p_actor->>'id';
  subject_key text := payload->>'subject';
  previous teacher_comment_tags;
  expected_rev numeric;
BEGIN
  IF NOT has_only_keys(payload, ARRAY['subject', 'tags']) OR NOT (payload ?& ARRAY['subject', 'tags'])
     OR jsonb_typeof(payload->'subject') <> 'string'
     OR subject_key NOT IN ('一般導師', '國語文', '數學', '英語文', '藝術', '健康與體育', '自然科學', '社會', '綜合活動')
     OR NOT valid_comment_quick_tags(payload->'tags') THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array('ppt.teacher_comment_tags', teacher_key, subject_key)::text, 0));
  SELECT * INTO previous FROM teacher_comment_tags WHERE teacher_id = teacher_key AND subject = subject_key;

  IF p_op->'expect' ? 'rev' THEN
    expected_rev := (p_op->'expect'->>'rev')::numeric;
  ELSE
    SELECT (entry->>'rev')::integer INTO expected_rev
    FROM operations op CROSS JOIN LATERAL jsonb_array_elements(op.receipt->'changes') entry
    WHERE op.class_id = p_op->>'class_id' AND op.op_id = p_op->'expect'->>'after_op'
      AND op.status = 'committed' AND op.type = 'comment_quick_tags.save'
      AND op.actor_kind = 'teacher' AND op.actor_id = teacher_key
      AND entry->>'entity' = 'comment_quick_tags' AND entry->'key' = to_jsonb(subject_key);
  END IF;
  IF expected_rev IS DISTINCT FROM coalesce(previous.rev, 0) THEN
    PERFORM reject_operation('STALE_STATE', jsonb_build_object(
      'rev', coalesce(previous.rev, 0), 'last_op_id', previous.last_op_id, 'value', previous.tags
    ));
  END IF;
END;
$fn$;

CREATE FUNCTION ppt.apply_comment_quick_tags(p_op jsonb, p_actor jsonb)
RETURNS ppt.operation_outcome
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
DECLARE
  teacher_key text := p_actor->>'id';
  subject_key text := p_op->'payload'->>'subject';
  next_tags jsonb := p_op->'payload'->'tags';
  previous teacher_comment_tags;
  target teacher_comment_tags;
  unchanged boolean;
BEGIN
  SELECT * INTO previous FROM teacher_comment_tags WHERE teacher_id = teacher_key AND subject = subject_key;
  unchanged := next_tags = coalesce(previous.tags, 'null'::jsonb);
  IF unchanged THEN
    target := previous;
  ELSE
    INSERT INTO teacher_comment_tags (teacher_id, subject, tags, rev, last_op_id)
    VALUES (teacher_key, subject_key, next_tags, coalesce(previous.rev, 0) + 1, p_op->>'op_id')
    ON CONFLICT (teacher_id, subject) DO UPDATE
      SET tags = excluded.tags, rev = excluded.rev, last_op_id = excluded.last_op_id
    RETURNING * INTO STRICT target;
  END IF;
  RETURN (
    operation_result(p_noop => unchanged),
    jsonb_build_array(entity_change('comment_quick_tags', to_jsonb(subject_key), coalesce(previous.rev, 0),
      coalesce(target.rev, 0), target.last_op_id, previous.tags, target.tags)),
    '[]'::jsonb
  )::operation_outcome;
END;
$fn$;

ALTER FUNCTION ppt.operation_definition(jsonb) RENAME TO operation_definition_before_comment_quick_tags;
ALTER FUNCTION ppt.check_operation_input_and_target(jsonb, jsonb)
  RENAME TO check_operation_input_and_target_before_comment_quick_tags;
ALTER FUNCTION ppt.apply_operation(jsonb, jsonb, timestamptz) RENAME TO apply_operation_before_comment_quick_tags;

CREATE OR REPLACE FUNCTION ppt.operation_definition(p_type jsonb)
RETURNS TABLE (roles text[], expect_mode text)
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
  SELECT ARRAY['teacher'], 'required'::text WHERE p_type = '"comment_quick_tags.save"'::jsonb
  UNION ALL
  SELECT * FROM operation_definition_before_comment_quick_tags(p_type)
  WHERE p_type IS DISTINCT FROM '"comment_quick_tags.save"'::jsonb;
$fn$;

CREATE OR REPLACE FUNCTION ppt.check_operation_input_and_target(p_op jsonb, p_actor jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
BEGIN
  IF p_op->>'type' = 'comment_quick_tags.save' THEN
    IF EXISTS (SELECT 1 FROM classes WHERE class_id = p_op->>'class_id' AND status = 'archived') THEN
      PERFORM reject_operation('CLASS_ARCHIVED');
    END IF;
    PERFORM validate_operation_expect(p_op);
    PERFORM check_comment_quick_tags(p_op, p_actor);
  ELSE
    PERFORM check_operation_input_and_target_before_comment_quick_tags(p_op, p_actor);
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION ppt.apply_operation(p_op jsonb, p_actor jsonb, p_time timestamptz)
RETURNS ppt.operation_outcome
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $fn$
BEGIN
  IF p_op->>'type' = 'comment_quick_tags.save' THEN
    RETURN apply_comment_quick_tags(p_op, p_actor);
  END IF;
  RETURN apply_operation_before_comment_quick_tags(p_op, p_actor, p_time);
END;
$fn$;

REVOKE ALL ON ppt.teacher_comment_tags FROM PUBLIC, ppt_web, ppt_agent, ppt_backup;
GRANT SELECT ON ppt.teacher_comment_tags TO ppt_web, ppt_backup;
REVOKE ALL ON FUNCTION
  ppt.valid_comment_quick_tags(jsonb), ppt.check_comment_quick_tags(jsonb, jsonb),
  ppt.apply_comment_quick_tags(jsonb, jsonb), ppt.operation_definition(jsonb),
  ppt.check_operation_input_and_target(jsonb, jsonb), ppt.apply_operation(jsonb, jsonb, timestamptz),
  ppt.operation_definition_before_comment_quick_tags(jsonb),
  ppt.check_operation_input_and_target_before_comment_quick_tags(jsonb, jsonb),
  ppt.apply_operation_before_comment_quick_tags(jsonb, jsonb, timestamptz)
  FROM PUBLIC, ppt_web, ppt_agent, ppt_backup;
END;
$migration$;
