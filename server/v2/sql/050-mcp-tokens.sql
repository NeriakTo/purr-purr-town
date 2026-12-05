CREATE TABLE IF NOT EXISTS ppt_web_state.mcp_tokens (
  token_id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE CHECK (token_hash COLLATE "C" ~ '^[0-9a-f]{64}$'),
  label text NOT NULL CHECK (btrim(label) <> ''),
  class_ids text[] NOT NULL CHECK (
    array_ndims(class_ids) = 1 AND cardinality(class_ids) > 0
    AND array_position(class_ids, NULL) IS NULL AND array_position(class_ids, '') IS NULL
  ),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);
