CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_transactions(
  p_token_hash text, p_class_id text, p_student_id text,
  p_after_time text, p_after_transaction_id text, p_limit integer
)
RETURNS TABLE (
  transaction_id text, student_id text, kind text, amount numeric, occurred_at text,
  reason text, rule_id text, op_id text, effective_amount numeric, reversed boolean, can_correct boolean
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT t.transaction_id, t.student_id, t.kind, t.amount, to_jsonb(t.occurred_at) #>> '{}',
      t.reason, t.rule_id, t.op_id, effective_transaction_amount(t), chain.reversed,
      NOT (t.voided OR t.chain_broken OR chain.reversed
        OR t.kind IN ('migration_opening_adjustment', 'legacy_orphan_correction')
        OR (t.kind = 'item_use' AND t.amount = 0))
    FROM transactions AS t
    CROSS JOIN LATERAL (
      SELECT EXISTS (
        SELECT 1 FROM transactions AS child
        WHERE child.class_id = t.class_id AND child.root_transaction_id = t.transaction_id AND child.kind = 'reversal'
      ) AS reversed
    ) AS chain
    WHERE t.class_id = p_class_id AND t.kind NOT IN ('correction', 'reversal')
      AND (p_student_id IS NULL OR t.student_id = p_student_id)
      AND (p_after_transaction_id IS NULL OR t.occurred_at < p_after_time::timestamptz
        OR (t.occurred_at = p_after_time::timestamptz AND t.transaction_id COLLATE "C" > p_after_transaction_id COLLATE "C"))
    ORDER BY t.occurred_at DESC, t.transaction_id COLLATE "C"
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_products(
  p_token_hash text, p_class_id text, p_after_product_id text, p_limit integer
)
RETURNS TABLE (
  product_id text, name text, icon text, description text, price numeric, price_unit text,
  stock integer, initial_stock integer, disabled boolean, rev integer, last_op_id text, price_points numeric
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT p.product_id, p.name, p.icon, p.description, p.price, p.price_unit,
      p.stock, p.initial_stock, p.disabled, p.rev, p.last_op_id, product_price_points(p)
    FROM products AS p
    WHERE p.class_id = p_class_id AND (p_after_product_id IS NULL OR p.product_id > p_after_product_id)
    ORDER BY p.product_id
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_backpacks(
  p_token_hash text, p_class_id text, p_student_id text, p_after_seat integer, p_after_student_id text, p_limit integer
)
RETURNS TABLE (student_id text, seat_number integer, balance numeric, items jsonb)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT st.student_id, st.seat_number, ac.balance, coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'item_id', i.item_id, 'product_id', i.product_id, 'product_name', i.product_name,
        'status', i.status, 'rev', i.rev, 'last_op_id', i.last_op_id
      ) ORDER BY i.item_id)
      FROM inventory_items AS i
      WHERE i.class_id = st.class_id AND i.student_id = st.student_id AND i.status IN ('held', 'used')
    ), '[]'::jsonb)
    FROM students AS st
    LEFT JOIN accounts AS ac ON ac.class_id = st.class_id AND ac.student_id = st.student_id
    WHERE st.class_id = p_class_id AND (p_student_id IS NULL OR st.student_id = p_student_id)
      AND (p_after_student_id IS NULL OR
        (st.seat_number IS NULL, coalesce(st.seat_number, 0), st.student_id) >
        (p_after_seat IS NULL, coalesce(p_after_seat, 0), p_after_student_id))
    ORDER BY st.seat_number NULLS LAST, st.student_id
    LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_get_transactions(text, text, text, text, text, integer),
  ppt_agent.mcp_get_products(text, text, text, integer),
  ppt_agent.mcp_get_backpacks(text, text, text, integer, text, integer)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_get_transactions(text, text, text, text, text, integer),
  ppt_agent.mcp_get_products(text, text, text, integer),
  ppt_agent.mcp_get_backpacks(text, text, text, integer, text, integer)
  TO ppt_web;
