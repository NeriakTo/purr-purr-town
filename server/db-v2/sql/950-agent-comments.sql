CREATE OR REPLACE VIEW ppt_agent.comments WITH (security_barrier = true) AS
SELECT c.class_id, c.student_id, c.semester, c.observation, c.comment, c.motto,
       c.locked_comment, c.locked_motto,
       c.suggestion->>'comment' AS suggestion_comment,
       c.suggestion->>'motto' AS suggestion_motto,
       coalesce(c.suggestion->>'op_id', c.suggestion->>'request_op_id') AS suggestion_id,
       c.rev, c.last_op_id
FROM ppt.comments c
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = c.class_id AND a.actor_kind = 'agent'
);
