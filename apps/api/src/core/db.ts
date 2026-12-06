import pg from 'pg';
import { config } from '../config.ts';

pg.types.setTypeParser(20, Number); // bigint paise → number; exact below 2^53 paise (₹90 trillion)
pg.types.setTypeParser(1082, (v: string) => v); // date → 'YYYY-MM-DD', no timezone shifts

/** Today's date in India, as 'YYYY-MM-DD'. */
export const todayIST = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
export type Db = pg.PoolClient;
export const SYSTEM = 'system';

/**
 * Runs fn in one transaction. scope = a business id (row-level security limits every query to that
 * business) or SYSTEM for cross-business work (login lookup, webhooks, jobs).
 */
export async function tx<T>(scope: string, fn: (c: Db) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (scope === SYSTEM) await c.query("SELECT set_config('app.system', 'on', true)");
    else await c.query("SELECT set_config('app.business_id', $1, true)", [scope]);
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function audit(c: Db, a: {
  businessId: string; userId?: string | null; action: string;
  entityType?: string; entityId?: string; data?: object; ip?: string;
}) {
  await c.query(
    'INSERT INTO audit_logs (business_id, user_id, action, entity_type, entity_id, data, ip) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [a.businessId, a.userId ?? null, a.action, a.entityType ?? null, a.entityId ?? null, a.data ?? null, a.ip ?? null],
  );
}

/** Row-level security is skipped for superusers and BYPASSRLS roles, so refuse them in production. */
export async function assertRlsApplies() {
  const { rows } = await pool.query('SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user');
  if (!rows[0]?.bypass) return;
  const msg = 'The database role bypasses row-level security. Connect as the retail_app role.';
  if (config.production) throw new Error(msg);
  console.warn(msg);
}
