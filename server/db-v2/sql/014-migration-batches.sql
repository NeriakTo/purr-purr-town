CREATE TABLE ppt.migration_batches (
  class_id text PRIMARY KEY REFERENCES ppt.classes (class_id),
  batch_id text NOT NULL UNIQUE,
  converter_version text NOT NULL,
  importer_version text NOT NULL,
  source_hash text NOT NULL,
  decisions jsonb NOT NULL,
  cutover_date date,
  validation_errors jsonb NOT NULL,
  converter_notices jsonb NOT NULL,
  import_notices jsonb NOT NULL,
  import_options jsonb NOT NULL,
  legacy_link_rulings jsonb,
  source_snapshot jsonb,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
