-- Supabase publishes the public schema through its REST "Data API" as the roles anon and
-- authenticated, and by default grants them every new table. All access here goes through our
-- own API, so they get nothing. On plain PostgreSQL (no such roles) the DO block does nothing.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') AND EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
    -- and for tables created by later migrations run as this same role
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
  END IF;
END $$;

-- Second layer for the tables without business_id: row-level security that admits only the app role.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY; -- only the migration role (its owner) uses it
CREATE POLICY app_only ON users TO retail_app USING (true) WITH CHECK (true);
CREATE POLICY app_only ON sessions TO retail_app USING (true) WITH CHECK (true);
CREATE POLICY app_only ON gateway_events TO retail_app USING (true) WITH CHECK (true);
