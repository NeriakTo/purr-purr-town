CREATE OR REPLACE FUNCTION ppt_agent.mcp_read_comments_with_assessments(
  p_token_hash text, p_class_id text, p_semester text, p_student_id text,
  p_after_seat integer, p_after_student_id text, p_limit integer
)
RETURNS TABLE (
  class_id text, student_id text, seat_number integer, name text, enrollment_status text, semester text,
  observation text, comment text, motto text, locked_comment jsonb, locked_motto jsonb,
  suggestion_comment text, suggestion_motto text, suggestion_id text, rev integer, last_op_id text,
  assessment jsonb, assessment_rev integer, assessment_last_op_id text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT c.*, coalesce(a.fields, '{}'::jsonb), coalesce(a.rev, 0), a.last_op_id
  FROM ppt_agent.mcp_read_comments(
    p_token_hash, p_class_id, p_semester, p_student_id, p_after_seat, p_after_student_id, p_limit
  ) AS c
  LEFT JOIN ppt.comment_assessments a USING (class_id, student_id, semester)
  ORDER BY c.seat_number NULLS LAST, c.student_id;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_read_comments_with_assessments(text, text, text, text, integer, text, integer)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_read_comments_with_assessments(text, text, text, text, integer, text, integer)
  TO ppt_web;

CREATE OR REPLACE VIEW ppt_agent.operations WITH (security_barrier = true) AS
SELECT o.class_id, o.op_id, o.actor_kind, o.type,
       CASE WHEN o.actor_kind = 'agent' THEN o.status END AS status,
       CASE WHEN o.actor_kind = 'agent' THEN o.code::text END AS code,
       o.class_seq,
       CASE WHEN o.actor_kind = 'agent' THEN o.recorded_at END AS recorded_at,
       o.committed_at,
       CASE WHEN o.actor_kind = 'agent' THEN o.batch_id END AS batch_id,
       s.seat_number AS target_seat_number,
       CASE WHEN o.actor_kind = 'agent' THEN
         CASE WHEN private_comment THEN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'student_id', o.payload->'student_id', 'semester', o.payload->'semester'
         )) ELSE o.payload END
       END AS payload,
       CASE WHEN o.actor_kind = 'agent' THEN o.expect END AS expect,
       CASE WHEN o.actor_kind = 'agent' THEN
         CASE WHEN private_comment THEN pg_catalog.jsonb_set(
           pg_catalog.jsonb_set(o.receipt, '{changes}', (
             SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'entity', change->'entity', 'key', change->'key',
               'prev_rev', change->'prev_rev', 'rev', change->'rev'
             ) ORDER BY position), '[]'::jsonb)
             FROM pg_catalog.jsonb_array_elements(o.receipt->'changes') WITH ORDINALITY AS entries(change, position)
           ), false), '{current}', pg_catalog.jsonb_build_object(
             'rev', o.receipt->'current'->'rev', 'last_op_id', o.receipt->'current'->'last_op_id'
           ), false
         ) ELSE o.receipt END
       END AS receipt
FROM ppt.operations o
LEFT JOIN ppt.students s ON s.class_id = o.class_id AND s.student_id = o.payload->>'student_id'
CROSS JOIN LATERAL (
  SELECT o.type IN ('comment.save', 'comment.set_lock', 'comment_assessment.save') AS private_comment
) AS projection
WHERE (o.actor_kind = 'agent' OR o.status = 'committed')
  AND EXISTS (
    SELECT 1 FROM ppt.class_authorizations a
    WHERE a.class_id = o.class_id AND a.actor_kind = 'agent'
  );
