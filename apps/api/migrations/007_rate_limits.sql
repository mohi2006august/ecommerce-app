-- Rate limits kept in the database (core/limits.ts), not in the server's memory: on hosts that run many
-- short-lived copies of the server (Vercel functions), each copy had its own counts, so limits on
-- password and code guessing and on sending login codes didn't hold. Keys are hashed (they contain
-- emails, phone numbers and IP addresses). Only the server's own system context touches the table.
CREATE TABLE rate_limits (
  key_hash text PRIMARY KEY,
  hits int NOT NULL,
  reset_at timestamptz NOT NULL
);

ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits FORCE ROW LEVEL SECURITY;
CREATE POLICY system_only ON rate_limits USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limits TO retail_app;
