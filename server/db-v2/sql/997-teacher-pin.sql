BEGIN;

CREATE SCHEMA ppt_teacher_auth;
CREATE TABLE ppt_teacher_auth.pins (
  teacher_id text PRIMARY KEY CHECK (teacher_id <> ''),
  salt text NOT NULL CHECK (salt ~ '^[0-9a-f]{32}$'),
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$')
);

REVOKE ALL ON SCHEMA ppt_teacher_auth FROM PUBLIC;
REVOKE ALL ON TABLE ppt_teacher_auth.pins FROM PUBLIC, ppt_agent, ppt_backup;
GRANT USAGE ON SCHEMA ppt_teacher_auth TO ppt_web;
GRANT SELECT, INSERT, UPDATE ON TABLE ppt_teacher_auth.pins TO ppt_web;

COMMIT;
