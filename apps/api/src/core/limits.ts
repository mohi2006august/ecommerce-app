// Rate limits, counted in the database so they hold across every copy of the server (Vercel runs many
// short-lived ones, each with its own memory). One atomic upsert per check: the window starts with the
// first hit and resets once it has passed. Keys are hashed before they're stored (they hold emails,
// phone numbers and IP addresses). Old rows are swept by cleanupExpired (modules/payments.ts).
import { config } from '../config.ts';
import { SYSTEM, tx } from './db.ts';
import { AppError, sha256 } from './http.ts';

// The test suite runs its files as parallel processes from one address: each keeps its own counts, as
// it would with one server per file, so they don't trip each other's limits.
const scope = process.env.NODE_ENV === 'test' ? `${process.pid}:` : '';

export async function rateLimit(key: string, max: number, windowMs: number) {
  const { rows: [r] } = await tx(SYSTEM, c => c.query(
    `INSERT INTO rate_limits (key_hash, hits, reset_at) VALUES ($1, 1, now() + make_interval(secs => $2))
     ON CONFLICT (key_hash) DO UPDATE SET
       hits = CASE WHEN rate_limits.reset_at <= now() THEN 1 ELSE rate_limits.hits + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= now() THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
     RETURNING hits`,
    [sha256(`${config.sessionSecret}:${scope}${key}`), windowMs / 1000]));
  if (r.hits > max) throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.');
}
