-- 新庫由安裝器依序套用，既有庫可直接重套。保留既有函式權限與座位列。
CREATE OR REPLACE FUNCTION ppt.validate_seating_payload(p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, ppt, pg_temp
AS $$
BEGIN
  IF NOT has_only_keys(p_payload, ARRAY['rows', 'cols', 'view', 'seats', 'objects', 'custom_objects'])
    OR NOT is_bounded_integer(p_payload->'rows', 1, 50)
    OR NOT is_bounded_integer(p_payload->'cols', 1, 50)
    OR NOT class_bounded_text(p_payload->'view', 1, 20)
    OR NOT is_json_object(p_payload->'seats') OR NOT is_json_object(p_payload->'objects')
    OR jsonb_typeof(p_payload->'custom_objects') IS DISTINCT FROM 'array' THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(p_payload->'seats')
    WHERE jsonb_typeof(value) <> 'string' OR value #>> '{}' = ''
  ) OR EXISTS (
    SELECT 1 FROM jsonb_each_text(p_payload->'seats') GROUP BY value HAVING count(*) > 1
  ) THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_payload->'seats') AS seat(position)
    WHERE (p_payload->'objects') ? seat.position
  ) THEN
    PERFORM reject_operation('INVALID_PAYLOAD');
  END IF;
END;
$$;
