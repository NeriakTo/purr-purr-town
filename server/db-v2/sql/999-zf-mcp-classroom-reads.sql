-- Keep the original roster function available for existing databases and callers.
CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_roster(
  p_token_hash text, p_class_id text, p_after_seat integer, p_after_student_id text, p_limit integer
)
RETURNS TABLE (
  student_id text, seat_number integer, name text, enrollment_status text, group_key text,
  exempt_rules jsonb, rev integer, last_op_id text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT st.student_id, st.seat_number, st.name, st.enrollment_status, st.group_key,
      st.exempt_rules, st.rev, st.last_op_id
    FROM students AS st
    WHERE st.class_id = p_class_id
      AND (p_after_student_id IS NULL OR
           (st.seat_number IS NULL, coalesce(st.seat_number, 0), st.student_id) >
           (p_after_seat IS NULL, coalesce(p_after_seat, 0), p_after_student_id))
    ORDER BY st.seat_number NULLS LAST, st.student_id
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_class_info(p_token_hash text, p_class_id text)
RETURNS TABLE (
  class_id text, name text, alias text, teacher_name text, school_year text, status text, rev integer, last_op_id text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);

  RETURN QUERY
    SELECT c.class_id, c.name, c.alias, c.teacher, c.school_year, c.status, c.rev, c.last_op_id
    FROM classes AS c WHERE c.class_id = p_class_id;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_groups(
  p_token_hash text, p_class_id text, p_after_group_key text, p_limit integer
)
RETURNS TABLE (group_key text, name text, leader_student_id text, rev integer, last_op_id text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT g.group_key, g.name, g.leader_student_id, g.rev, g.last_op_id
    FROM groups AS g
    WHERE g.class_id = p_class_id AND (p_after_group_key IS NULL OR g.group_key > p_after_group_key)
    ORDER BY g.group_key
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_announcements(
  p_token_hash text, p_class_id text, p_after_announcement_id text, p_limit integer
)
RETURNS TABLE (
  announcement_id text, text text, color text, rotation numeric, removed boolean, rev integer, last_op_id text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);
  PERFORM require_mcp_page_limit(p_limit);

  RETURN QUERY
    SELECT a.announcement_id, a.text, a.color, a.rotation, a.removed, a.rev, a.last_op_id
    FROM announcements AS a
    WHERE a.class_id = p_class_id AND (p_after_announcement_id IS NULL OR a.announcement_id > p_after_announcement_id)
    ORDER BY a.announcement_id
    LIMIT p_limit;
END;
$$;

CREATE OR REPLACE FUNCTION ppt_agent.mcp_get_seating(p_token_hash text, p_class_id text)
RETURNS TABLE (
  rows integer, cols integer, view text, seats jsonb, objects jsonb, custom_objects jsonb, rev integer, last_op_id text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  PERFORM require_mcp_read_class(p_token_hash, p_class_id);

  RETURN QUERY
    SELECT s.rows, s.cols, s.view, s.seats, s.objects, s.custom_objects, s.rev, s.last_op_id
    FROM seating AS s WHERE s.class_id = p_class_id;
END;
$$;

REVOKE ALL ON FUNCTION ppt_agent.mcp_get_roster(text, text, integer, text, integer),
  ppt_agent.mcp_get_class_info(text, text), ppt_agent.mcp_get_groups(text, text, text, integer),
  ppt_agent.mcp_get_announcements(text, text, text, integer), ppt_agent.mcp_get_seating(text, text)
  FROM PUBLIC, ppt_agent, ppt_backup;
GRANT EXECUTE ON FUNCTION ppt_agent.mcp_get_roster(text, text, integer, text, integer),
  ppt_agent.mcp_get_class_info(text, text), ppt_agent.mcp_get_groups(text, text, text, integer),
  ppt_agent.mcp_get_announcements(text, text, text, integer), ppt_agent.mcp_get_seating(text, text)
  TO ppt_web;
