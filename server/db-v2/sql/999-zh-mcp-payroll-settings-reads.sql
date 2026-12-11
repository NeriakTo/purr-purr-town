CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_rule_catalog(
  p_token_hash text, p_class_id text, p_after_rule_id text, p_limit integer
)
RETURNS TABLE (
  rule_id text, kind text, event text, name text, amount numeric, icon text, category text,
  enabled boolean, rev integer, last_op_id text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT r.rule_id, r.kind, r.event::text, v.name, v.amount, v.icon, v.category,
      NOT r.disabled, r.rev, r.last_op_id
    FROM rules AS r
    JOIN rule_versions AS v ON (v.class_id, v.rule_id, v.rev) = (r.class_id, r.rule_id, r.rev)
    WHERE r.class_id = p_class_id AND (p_after_rule_id IS NULL OR r.rule_id > p_after_rule_id)
    ORDER BY r.rule_id
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_jobs(
  p_token_hash text, p_class_id text, p_after_job_id text, p_limit integer
)
RETURNS TABLE (
  job_id text, title text, salary numeric, icon text, cycle text, category text, enabled boolean,
  assignee_ids jsonb, is_duty_job boolean, rev integer, last_op_id text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT j.job_id, j.title, j.salary, j.icon, j.cycle, j.category, NOT j.disabled,
      j.assignee_ids, coalesce(j.job_id = duty_job_id(p_class_id), false), j.rev, j.last_op_id
    FROM jobs AS j
    WHERE j.class_id = p_class_id AND (p_after_job_id IS NULL OR j.job_id > p_after_job_id)
    ORDER BY j.job_id
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_duties(
  p_token_hash text, p_class_id text, p_date text, p_after_date text, p_limit integer
)
RETURNS TABLE (date text, student_ids jsonb, rev integer, last_op_id text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT to_char(d.duty_date, 'YYYY-MM-DD'), d.student_ids, d.rev, d.last_op_id
    FROM daily_duties AS d
    WHERE d.class_id = p_class_id AND (p_date IS NULL OR to_char(d.duty_date, 'YYYY-MM-DD') = p_date)
      AND (p_after_date IS NULL OR d.duty_date < p_after_date::date)
    ORDER BY d.duty_date DESC
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_settings(p_token_hash text, p_class_id text)
RETURNS TABLE (key text, value jsonb, rev integer, last_op_id text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);

  RETURN QUERY
    SELECT s.key, s.value, s.rev, s.last_op_id
    FROM settings_entries AS s
    WHERE s.class_id = p_class_id AND s.key IN (
      'currency', 'correctionOverdueGraceDays', 'currentSemester', 'taskTypes', 'ruleCategories',
      'semesterPeriods', 'shopMeta', 'dutyJobId', 'schoolCommentClass', 'subjects'
    )
    ORDER BY s.key;
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_get_rule_catalog(text, text, text, integer),
  ppt_agent.mcp_get_jobs(text, text, text, integer), ppt_agent.mcp_get_duties(text, text, text, text, integer),
  ppt_agent.mcp_get_settings(text, text) FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_get_rule_catalog(text, text, text, integer),
  ppt_agent.mcp_get_jobs(text, text, text, integer), ppt_agent.mcp_get_duties(text, text, text, text, integer),
  ppt_agent.mcp_get_settings(text, text) TO ppt_web;
