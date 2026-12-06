CREATE OR REPLACE FUNCTION ppt.lock_agent_call_id(p_call_id text)
RETURNS void
LANGUAGE sql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(p_call_id, 604));
$$;

CREATE OR REPLACE FUNCTION ppt.submit_locked_agent_batch(
  p_class_id text, p_call_id text, p_ops jsonb, p_actor jsonb, p_note text, p_mcp_token_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
DECLARE
  call_time timestamptz := clock_timestamp();
  context jsonb := jsonb_build_object('class_id', p_class_id, 'batch_id', p_call_id);
  ops jsonb;
  entries jsonb;
  existing agent_calls;
  new_ops jsonb;
  limits agent_limits;
  attempt agent_batch_attempt;
  receipts jsonb;
  held_inputs jsonb;
BEGIN
  SELECT jsonb_agg(op || context ORDER BY position) INTO ops
  FROM jsonb_array_elements(p_ops) WITH ORDINALITY AS inputs(op, position);
  entries := agent_call_entries(ops);

  SELECT * INTO existing FROM agent_calls WHERE call_id = p_call_id;
  IF FOUND THEN
    IF NOT agent_call_matches(existing, p_class_id, entries) THEN
      RETURN agent_retry_receipt(p_call_id, 'CALL_ID_REUSED');
    END IF;
    RETURN agent_batch_receipts(p_class_id, p_call_id, entries, p_actor, '{}'::jsonb);
  END IF;

  new_ops := agent_new_operations(ops);
  IF p_mcp_token_id IS NOT NULL THEN
    receipts := execute_new_mcp_operations(new_ops, p_actor, p_ops);
    PERFORM store_agent_call(p_class_id, p_call_id, p_note, entries, receipts, call_time, NULL);
    UPDATE agent_calls SET mcp_token_id = p_mcp_token_id WHERE call_id = p_call_id;
    RETURN agent_batch_receipts(p_class_id, p_call_id, entries, p_actor, receipts);
  END IF;

  limits := load_agent_limits(p_class_id);
  attempt := try_agent_batch(p_class_id, new_ops, p_actor, call_time, limits);
  receipts := attempt.receipts;
  IF attempt.held_reason IS NOT NULL THEN
    IF (SELECT count(*) FROM agent_pending_confirmations(p_class_id)) >= limits.max_pending_held THEN
      RETURN agent_retry_receipt(p_call_id, 'HELD_QUEUE_FULL');
    END IF;
    receipts := store_held_agent_operations(new_ops, p_actor, call_time, attempt.held_reason);
    held_inputs := new_ops;
  END IF;
  PERFORM store_agent_call(p_class_id, p_call_id, p_note, entries, receipts, call_time, held_inputs);
  RETURN agent_batch_receipts(p_class_id, p_call_id, entries, p_actor, receipts);
END;
$$;

CREATE OR REPLACE FUNCTION ppt.submit_locked_agent_batch(
  p_class_id text, p_call_id text, p_ops jsonb, p_actor jsonb, p_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM lock_agent_call_id(p_call_id);
  RETURN submit_locked_agent_batch(p_class_id, p_call_id, p_ops, p_actor, p_note, NULL);
END;
$$;
