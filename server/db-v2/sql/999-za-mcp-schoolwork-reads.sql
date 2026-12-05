CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_students(
  p_token_hash text, p_class_id text, p_after_seat integer, p_after_student_id text, p_limit integer
)
RETURNS TABLE (student_id text, seat_number integer, name text, enrollment_status text, group_key text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT st.student_id, st.seat_number, st.name, st.enrollment_status, st.group_key
    FROM ppt_agent.students st
    WHERE st.class_id = p_class_id
      AND (p_after_student_id IS NULL OR
           (st.seat_number IS NULL, coalesce(st.seat_number, 0), st.student_id) >
           (p_after_seat IS NULL, coalesce(p_after_seat, 0), p_after_student_id))
    ORDER BY st.seat_number NULLS LAST, st.student_id
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_rules(
  p_token_hash text, p_class_id text, p_after_rule_id text, p_limit integer
)
RETURNS TABLE (rule_id text, name text, enabled boolean, amount numeric, rev integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT r.rule_id, r.name, NOT r.disabled, r.amount, r.rev
    FROM ppt_agent.rules r
    WHERE r.class_id = p_class_id AND r.kind = 'manual'
      AND (p_after_rule_id IS NULL OR r.rule_id > p_after_rule_id)
    ORDER BY r.rule_id
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_tasks_and_submissions(
  p_token_hash text, p_class_id text, p_after_task_id text, p_after_student_id text, p_limit integer
)
RETURNS TABLE (
  task_id text, title text, task_status text, due_on text, student_id text, status text,
  rev integer, last_op_id text, has_pending_proposal boolean, has_unresolved_legacy_effect boolean
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT t.task_id, t.title, CASE WHEN t.voided THEN 'voided' ELSE 'active' END,
           to_char(t.due_on, 'YYYY-MM-DD'), s.student_id, s.status, s.rev, s.last_op_id,
           EXISTS (
             SELECT 1 FROM ppt.confirmations cf
             WHERE cf.class_id = t.class_id AND cf.task_id = t.task_id AND cf.student_id = s.student_id
               AND cf.kind = 'leader_proposal' AND cf.status = 'pending'
           ),
           coalesce(s.has_unresolved_legacy_effect, false)
    FROM ppt_agent.tasks t
    LEFT JOIN ppt_agent.submissions s ON s.class_id = t.class_id AND s.task_id = t.task_id
    WHERE t.class_id = p_class_id
      AND (p_after_task_id IS NULL OR (t.task_id, coalesce(s.student_id, '')) >
                                      (p_after_task_id, coalesce(p_after_student_id, '')))
    ORDER BY t.task_id, coalesce(s.student_id, '')
    LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_get_students(text, text, integer, text, integer),
  ppt_agent.mcp_get_rules(text, text, text, integer),
  ppt_agent.mcp_get_tasks_and_submissions(text, text, text, text, integer)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_get_students(text, text, integer, text, integer),
  ppt_agent.mcp_get_rules(text, text, text, integer),
  ppt_agent.mcp_get_tasks_and_submissions(text, text, text, text, integer)
  TO ppt_web;
