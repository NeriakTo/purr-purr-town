-- Recreate the function because PostgreSQL cannot replace its output columns in place.
DROP FUNCTION IF EXISTS ppt_agent.mcp_get_schoolwork(text, text, text, text, text, integer);

CREATE FUNCTION ppt_agent.mcp_get_schoolwork(
  p_token_hash text, p_class_id text, p_after_task_id text, p_after_student_id text,
  p_after_correction_id text, p_limit integer
)
RETURNS TABLE (
  task_id text, task_status text, due_on text, task_type text, published_on text,
  task_rev integer, task_last_op_id text, has_page_text boolean, assignee_ids jsonb,
  student_id text, status text, rev integer, last_op_id text,
  has_pending_proposal boolean, has_unresolved_legacy_effect boolean, correction jsonb,
  title text, page_text text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    WITH selected AS MATERIALIZED (
      SELECT t.task_id, student.student_id, c.correction_id
      FROM tasks AS t
      LEFT JOIN LATERAL (
        SELECT s.student_id FROM submissions AS s
        WHERE s.class_id = p_class_id AND s.task_id = t.task_id AND s.assignment_active
        UNION
        SELECT r.student_id FROM corrections AS r
        WHERE r.class_id = p_class_id AND r.task_id = t.task_id
      ) AS student ON true
      LEFT JOIN corrections AS c
        ON c.class_id = p_class_id AND c.task_id = t.task_id AND c.student_id = student.student_id
      WHERE t.class_id = p_class_id
        AND (p_after_task_id IS NULL OR (t.task_id, coalesce(student.student_id, ''), coalesce(c.correction_id, '')) >
          (p_after_task_id, coalesce(p_after_student_id, ''), coalesce(p_after_correction_id, '')))
      ORDER BY t.task_id, coalesce(student.student_id, ''), coalesce(c.correction_id, '')
      LIMIT p_limit
    ), assignments AS MATERIALIZED (
      SELECT id.task_id, CASE WHEN creation.op_id IS NOT NULL THEN creation.payload->'assignee_ids'
        ELSE to_jsonb(ARRAY(
          SELECT s.student_id FROM submissions AS s
          WHERE s.class_id = p_class_id AND s.task_id = id.task_id AND s.assignment_active
          ORDER BY s.student_id
        )) END AS ids
      FROM (SELECT DISTINCT page.task_id FROM selected AS page) AS id
      LEFT JOIN operations AS creation ON creation.class_id = p_class_id
        AND creation.payload->>'task_id' = id.task_id AND creation.type = 'task.create' AND creation.status = 'committed'
    )
    SELECT t.task_id, CASE WHEN t.voided THEN 'voided' ELSE 'active' END,
      to_char(t.due_on, 'YYYY-MM-DD'), t.task_type, to_char(t.published_on, 'YYYY-MM-DD'),
      t.rev, t.last_op_id, coalesce(t.page_text <> '', false), assignment.ids,
      page.student_id, s.status, s.rev, s.last_op_id,
      EXISTS (
        SELECT 1 FROM confirmations AS cf
        WHERE cf.class_id = p_class_id AND cf.task_id = page.task_id AND cf.student_id = page.student_id
          AND cf.kind = 'leader_proposal' AND cf.status = 'pending'
      ),
      coalesce(s.has_unresolved_legacy_effect, false),
      CASE WHEN c.correction_id IS NOT NULL THEN jsonb_build_object(
        'correction_id', c.correction_id, 'task_id', c.task_id, 'student_id', c.student_id,
        'round', c.round, 'status', c.status, 'due_on', to_char(c.due_on, 'YYYY-MM-DD'), 'rev', c.rev
      ) END, t.title, t.page_text
    FROM selected AS page
    JOIN tasks AS t ON t.class_id = p_class_id AND t.task_id = page.task_id
    JOIN assignments AS assignment ON assignment.task_id = page.task_id
    LEFT JOIN ppt_agent.submissions AS s
      ON s.class_id = p_class_id AND s.task_id = page.task_id AND s.student_id = page.student_id
    LEFT JOIN corrections AS c ON c.class_id = p_class_id AND c.correction_id = page.correction_id
    ORDER BY page.task_id, coalesce(page.student_id, ''), coalesce(page.correction_id, '');
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_get_schoolwork(text, text, text, text, text, integer)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_get_schoolwork(text, text, text, text, text, integer) TO ppt_web;
