// Local Postgres for dev and tests (no Docker needed). Production uses a managed Postgres.
// embedded-postgres supplies the binaries and creates the cluster; pg_ctl starts and stops it, because
// the package's own stop() force-kills on Windows and can leave workers holding the port.
// Usage: pnpm db (start in the background) · pnpm db:stop
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dataDir = (dir: string) => fileURLToPath(new URL(`../${dir}`, import.meta.url));
async function pgCtl(args: string[]) {
  // binary.js isn't in the package's exports map, so import it by path
  const { default: getBinaries } = await import(new URL('../node_modules/embedded-postgres/dist/binary.js', import.meta.url).href);
  execFileSync((await getBinaries()).pg_ctl, args, { stdio: 'ignore' });
}

export async function stopPostgres(dir: string) {
  await pgCtl(['stop', '-m', 'fast', '-D', dataDir(dir)]);
}

export async function startPostgres(o: { dir: string; port: number; databases: string[]; fresh?: boolean }) {
  const databaseDir = dataDir(o.dir);
  if (o.fresh) {
    await stopPostgres(o.dir).catch(() => {}); // a crashed earlier run may have left it running
    rmSync(databaseDir, { recursive: true, force: true });
  }
  if (!existsSync(databaseDir)) {
    await new EmbeddedPostgres({
      databaseDir, user: 'postgres', password: 'postgres', autoRehydrateSymlinks: true, onLog: () => {},
      initdbFlags: ['--encoding=UTF8', '--locale=C'], // Windows defaults to WIN1252, which can't store ₹ or Indian scripts
    }).initialise();
  }
  const running = await pgCtl(['status', '-D', databaseDir]).then(() => true, () => false);
  if (!running) await pgCtl(['start', '-w', '-D', databaseDir, '-o', `-p ${o.port}`, '-l', `${databaseDir}/server.log`]);

  const c = new pg.Client({ host: 'localhost', port: o.port, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();
  // Migrations run as retail_owner; the app runs as retail_app so row-level security applies
  // (superusers and table owners skip RLS).
  await c.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'retail_owner') THEN CREATE ROLE retail_owner LOGIN PASSWORD 'retail_owner'; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'retail_app') THEN CREATE ROLE retail_app LOGIN PASSWORD 'retail_app'; END IF;
  END $$`);
  for (const db of o.databases) {
    const { rowCount } = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [db]);
    if (!rowCount) await c.query(`CREATE DATABASE ${db} OWNER retail_owner`);
  }
  await c.end();
}

if (import.meta.main) {
  if (process.argv[2] === 'stop') {
    await stopPostgres('.data/pg');
    console.log('Postgres stopped.');
  } else {
    await startPostgres({ dir: '.data/pg', port: 5433, databases: ['retail'] });
    console.log('Postgres is running in the background on localhost:5433. Stop it with: pnpm db:stop');
  }
}
