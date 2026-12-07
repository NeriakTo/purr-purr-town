ALTER TABLE ppt.agent_calls ADD COLUMN IF NOT EXISTS mcp_token_id uuid;

CREATE OR REPLACE FUNCTION ppt.mcp_rule_already_applied(p_op jsonb, p_time timestamptz)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM agent_rule_targets(jsonb_build_array(p_op)) AS target
    WHERE EXISTS (
      SELECT 1 FROM transactions AS tx
      WHERE tx.class_id = p_op->>'class_id' AND tx.kind = 'adjust'
        AND tx.student_id = target.student_id AND tx.rule_id = target.rule_id
        AND (tx.occurred_at AT TIME ZONE 'Asia/Taipei')::date = (p_time AT TIME ZONE 'Asia/Taipei')::date
        AND NOT EXISTS (
          SELECT 1 FROM transactions AS reversal
          WHERE reversal.class_id = tx.class_id AND reversal.kind = 'reversal'
            AND reversal.root_transaction_id = tx.transaction_id
        )
    ) OR EXISTS (
      SELECT 1 FROM agent_pending_operations(p_op->>'class_id') AS pending
      WHERE pending.type = 'points.apply_rule'
        AND pending.payload->'student_id' = to_jsonb(target.student_id)
        AND pending.payload->'rule_id' = to_jsonb(target.rule_id)
    )
  );
$$;

-- Existing databases keep the earlier overload after the signature change.
DROP FUNCTION IF EXISTS ppt.execute_new_mcp_operations(jsonb, jsonb);

CREATE OR REPLACE FUNCTION ppt.execute_new_mcp_operations(p_ops jsonb, p_actor jsonb, p_call_ops jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  op jsonb;
  receipts jsonb := '{}';
  seen_rules text[] := '{}';
  target_key text;
  repeated boolean;
  same_call_target boolean;
BEGIN
  FOR op IN SELECT value FROM jsonb_array_elements(p_ops) WITH ORDINALITY ORDER BY ordinality
  LOOP
    SELECT jsonb_build_array(student_id, rule_id)::text INTO target_key
    FROM agent_rule_targets(jsonb_build_array(op));
    repeated := coalesce(target_key = ANY(seen_rules), false);
    same_call_target := CASE op->>'type'
      WHEN 'op.undo' THEN EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_call_ops) AS target
        WHERE target->>'op_id' = op->'payload'->>'target_op_id'
      )
      WHEN 'batch.undo' THEN op->>'batch_id' = op->'payload'->>'batch_id'
      ELSE false
    END;
    receipts := receipts || jsonb_build_object(
      op->>'op_id', submit_locked_operation(op, p_actor, true, repeated, same_call_target)
    );
    IF target_key IS NOT NULL AND NOT repeated THEN
      seen_rules := array_append(seen_rules, target_key);
    END IF;
  END LOOP;
  RETURN receipts;
END;
$$;

REVOKE EXECUTE ON FUNCTION ppt.execute_new_mcp_operations(jsonb, jsonb, jsonb) FROM PUBLIC;

-- Keep balance subtraction exact, including accounts with imported fractional balances.
CREATE OR REPLACE FUNCTION ppt.mcp_task_void_result(p_changes jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT jsonb_build_object(
    'reversal_amounts', coalesce(jsonb_agg(jsonb_build_object(
      'student_id', change->'key'->>'student_id', 'amount', amount
    ) ORDER BY position) FILTER (WHERE entity = 'account' AND amount <> 0), '[]'::jsonb),
    'cancelled_proposal_count', count(*) FILTER (WHERE entity = 'confirmation')
  )
  FROM jsonb_array_elements(p_changes) WITH ORDINALITY AS entries(change, position)
  CROSS JOIN LATERAL (
    SELECT change->>'entity' AS entity,
      CASE WHEN change->>'entity' = 'account' THEN
        (change->'value'->>'balance')::numeric - (change->'prev_value'->>'balance')::numeric
      END AS amount
  ) AS fields;
$$;

REVOKE ALL ON FUNCTION ppt.mcp_task_void_result(jsonb) FROM PUBLIC, ppt_web, ppt_agent, ppt_backup;

-- An op_id can refer to a legacy call; never return data from an operation outside the MCP allowlist.
CREATE OR REPLACE FUNCTION ppt.mask_mcp_batch_receipts(p_result jsonb, p_ops jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  IF NOT (p_result ? 'receipts') THEN
    RETURN p_result;
  END IF;
  RETURN jsonb_set(p_result, '{receipts}', (
    SELECT jsonb_agg(
      CASE WHEN op->>'type' = 'task.void' AND receipt->>'status' = 'committed'
               AND mcp_operation_allowed(op->>'type') THEN
             jsonb_set(receipt, '{result}', receipt->'result' || mcp_task_void_result(receipt->'changes'))
           WHEN op->>'type' = 'op.undo' AND receipt->>'status' = 'committed'
               AND mcp_operation_allowed(op->>'type') THEN
             jsonb_set(receipt, '{result}', receipt->'result' || jsonb_build_object(
               'target_type', (
                 SELECT original.type
                 FROM operations AS reversed
                 JOIN operations AS original ON original.class_id = reversed.class_id
                   AND original.op_id = reversed.payload->>'target_op_id'
                 WHERE reversed.op_id = entries.receipt->>'op_id'
               ),
               'reversal_amounts', mcp_task_void_result(receipt->'changes')->'reversal_amounts'
             ))
           WHEN mcp_operation_allowed(op->>'type')
               OR receipt->>'code' IN ('FORBIDDEN_ROLE', 'OP_ID_REUSED') THEN receipt
        ELSE retry_receipt(op->>'op_id', 'OP_ID_REUSED')
      END ORDER BY position
    )
    FROM ROWS FROM (jsonb_array_elements(p_ops), jsonb_array_elements(p_result->'receipts'))
      WITH ORDINALITY AS entries(op, receipt, position)
  ));
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_submit_operations(
  p_token_hash text, p_class_id text, p_call_id text, p_note text, p_ops jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  v_token_id uuid;
  v_expires_at timestamptz;
  actor jsonb := agent_actor();
BEGIN
  PERFORM require_read_committed();
  IF NOT valid_agent_envelope(p_class_id, p_ops, p_note) THEN
    RETURN agent_retry_receipt(p_call_id, 'BAD_ENVELOPE');
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_ops) AS op
    WHERE NOT has_only_keys(op, ARRAY['op_id', 'type', 'payload', 'expect'])
  ) THEN
    RETURN agent_retry_receipt(p_call_id, 'BAD_ENVELOPE');
  END IF;
  IF NOT valid_agent_ids(p_call_id, p_ops) THEN
    RETURN agent_retry_receipt(p_call_id, 'INVALID_OP_ID');
  END IF;

  SELECT t.token_id, t.expires_at INTO v_token_id, v_expires_at
  FROM ppt_web_state.mcp_tokens t
  WHERE t.token_hash = p_token_hash AND t.revoked_at IS NULL
    AND (t.expires_at IS NULL OR t.expires_at > clock_timestamp())
    AND p_class_id = ANY (t.class_ids)
  FOR SHARE;
  IF NOT FOUND OR NOT lock_authorized_class(p_class_id, actor) THEN
    RETURN agent_retry_receipt(p_call_id, 'CLASS_FORBIDDEN');
  END IF;

  PERFORM lock_agent_call_id(p_call_id);
  IF v_expires_at <= clock_timestamp() THEN
    RETURN agent_retry_receipt(p_call_id, 'CLASS_FORBIDDEN');
  END IF;
  RETURN mask_mcp_batch_receipts(
    submit_locked_agent_batch(p_class_id, p_call_id, p_ops, actor, p_note, v_token_id), p_ops
  );
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_submit_operations(text, text, text, text, jsonb)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_submit_operations(text, text, text, text, jsonb) TO ppt_web;
