import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';

/** Applies migrations/*.sql in name order, each in its own transaction. Run as the owner role. */
export async function migrate(url: string) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    const dir = new URL('../migrations/', import.meta.url);
    for (const name of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await c.query('BEGIN');
      try {
        await c.query(await readFile(new URL(name, dir), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await c.query('COMMIT');
        console.log(`migrated ${name}`);
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await c.end();
  }
}

if (import.meta.main) {
  await migrate(process.env.MIGRATION_DATABASE_URL ?? 'postgres://retail_owner:retail_owner@localhost:5433/retail');
}
