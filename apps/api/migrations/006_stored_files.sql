-- Uploaded files kept in the database, for hosts with no lasting disk (Vercel functions, Render's free
-- plan). Used when FILE_STORAGE=database (core/storage.ts); otherwise files are on disk.
-- Only the server's own system context touches it: shops never query it directly.
CREATE TABLE stored_files (
  key text PRIMARY KEY,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE stored_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE stored_files FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON stored_files USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, DELETE ON stored_files TO retail_app;
