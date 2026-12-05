-- server/v2/read/classroom-rows.js:52,65,73 exposes comments, assessments and currentSemester.
-- src/revamp/comments/comment-model.js:31,37-47 uses their union with the configured or calendar term.
CREATE OR REPLACE FUNCTION ppt_agent.mcp_list_classes(p_class_ids text[])
RETURNS TABLE (class_id text, name text, school_year text, semesters text[])
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
  SELECT c.class_id, c.name, c.school_year,
         ARRAY(
           SELECT term.semester
           FROM (
             SELECT CASE
               WHEN jsonb_typeof(s.value) = 'string' AND
                    (s.value #>> '{}') COLLATE "C" ~ '^[0-9]{2,3}-[12]$' THEN s.value #>> '{}'
               ELSE ppt.semester_at((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei')::date)
             END AS semester
             UNION
             SELECT r.semester FROM ppt_agent.comments r
             WHERE r.class_id = c.class_id AND r.semester COLLATE "C" ~ '^[0-9]{2,3}-[12]$'
             UNION
             SELECT a.semester FROM ppt.comment_assessments a WHERE a.class_id = c.class_id
           ) AS term
           ORDER BY replace(term.semester, '-', '.')::numeric DESC, term.semester
         ) AS semesters
  FROM ppt_agent.classes c
  LEFT JOIN ppt_agent.class_settings s ON s.class_id = c.class_id AND s.key = 'currentSemester'
  WHERE c.class_id = ANY (p_class_ids)
  ORDER BY c.class_id;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_read_comments(
  p_class_ids text[], p_class_id text, p_semester text, p_student_id text,
  p_after_seat integer, p_after_student_id text, p_limit integer
)
RETURNS TABLE (
  class_id text, student_id text, seat_number integer, name text, enrollment_status text, semester text,
  observation text, comment text, motto text, locked_comment jsonb, locked_motto jsonb,
  suggestion_comment text, suggestion_motto text, suggestion_id text, rev integer, last_op_id text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  IF NOT coalesce(p_class_id = ANY (p_class_ids), false)
     OR NOT EXISTS (SELECT 1 FROM ppt_agent.classes c WHERE c.class_id = p_class_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'MCP_CLASS_FORBIDDEN';
  END IF;
  -- Keep in sync with the write validation in 375-comment-operations.sql:32-39.
  IF p_semester IS NULL OR p_semester COLLATE "C" !~ '^[0-9]{2,3}-[12]$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'MCP_INVALID_SEMESTER';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'MCP_INVALID_LIMIT';
  END IF;

  RETURN QUERY
    SELECT st.class_id, st.student_id, st.seat_number, st.name, st.enrollment_status, p_semester,
           coalesce(c.observation, ''), coalesce(c.comment, ''), coalesce(c.motto, ''),
           coalesce(c.locked_comment, 'false'::jsonb), coalesce(c.locked_motto, 'false'::jsonb),
           c.suggestion_comment, c.suggestion_motto, c.suggestion_id, coalesce(c.rev, 0), c.last_op_id
    FROM ppt_agent.students st
    LEFT JOIN ppt_agent.comments c
      ON c.class_id = st.class_id AND c.student_id = st.student_id AND c.semester = p_semester
    WHERE st.class_id = p_class_id
      AND (st.student_id = p_student_id OR (p_student_id IS NULL AND st.enrollment_status = 'enrolled'))
      AND (p_after_student_id IS NULL OR
           (st.seat_number IS NULL, coalesce(st.seat_number, 0), st.student_id) >
           (p_after_seat IS NULL, coalesce(p_after_seat, 0), p_after_student_id))
    ORDER BY st.seat_number NULLS LAST, st.student_id
    LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_list_classes(text[]),
  ppt_agent.mcp_read_comments(text[], text, text, text, integer, text, integer)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT USAGE ON SCHEMA ppt_agent TO ppt_web;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_list_classes(text[]),
  ppt_agent.mcp_read_comments(text[], text, text, text, integer, text, integer)
  TO ppt_web;
