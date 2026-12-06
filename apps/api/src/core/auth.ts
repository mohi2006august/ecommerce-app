import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { audit, pool, SYSTEM, tx, type Db } from './db.ts';
import { AppError, getCookie, newToken, notFound, setCookie, sha256 } from './http.ts';

// ── Passwords: Argon2id with OWASP settings, stored alongside each hash so they can be raised later ──
const argon = promisify(argon2);
const COST = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };

export async function hashPassword(password: string) {
  const nonce = randomBytes(16);
  const tag = await argon('argon2id', { message: password, nonce, ...COST });
  return ['argon2id', COST.memory, COST.passes, COST.parallelism, nonce.toString('base64'), tag.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string) {
  const [alg, memory, passes, parallelism, nonce, tag] = stored.split('$');
  if (alg !== 'argon2id') return false;
  const expected = Buffer.from(tag, 'base64');
  const actual = await argon('argon2id', {
    message: password, nonce: Buffer.from(nonce, 'base64'),
    memory: +memory, passes: +passes, parallelism: +parallelism, tagLength: expected.length,
  });
  return timingSafeEqual(actual, expected);
}

/** Verified against when an email doesn't exist, so response time doesn't reveal registered emails. */
export const dummyHash = hashPassword('timing-equaliser');

// ── Sessions: opaque random tokens in HttpOnly cookies, stored hashed, revocable instantly ──
const KINDS = {
  staff: { cookie: 'sid', path: '/api', idle: '30 minutes', maxAge: 12 * 3600 },
  customer: { cookie: 'cid', path: '/store', idle: '30 days', maxAge: 30 * 86400 },
};

export type Staff = {
  kind: 'staff'; sessionId: string; businessId: string; userId: string;
  role: string; permissions: Set<string>; limits: Record<string, number>;
};
export type Customer = { kind: 'customer'; sessionId: string; businessId: string; partyId: string };

declare module 'fastify' {
  interface FastifyRequest { actor?: Staff | Customer; shopId?: string }
  // Every route declares `auth`: 'public' | 'customer' | 'staff' | a permission such as 'products.create'.
  interface FastifyContextConfig { auth?: string }
}

export async function startSession(req: FastifyRequest, reply: FastifyReply, kind: 'staff' | 'customer', businessId: string, subjectId: string) {
  const token = newToken(), k = KINDS[kind];
  await pool.query(
    `INSERT INTO sessions (token_hash, kind, business_id, user_id, party_id, ip, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8))`,
    [sha256(token), kind, businessId, kind === 'staff' ? subjectId : null, kind === 'customer' ? subjectId : null,
      req.ip, req.headers['user-agent']?.slice(0, 300) ?? null, k.maxAge]);
  setCookie(reply, k.cookie, token, k.path, k.maxAge);
}

export async function endSession(req: FastifyRequest, reply: FastifyReply) {
  const a = req.actor!;
  await pool.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [a.sessionId]);
  setCookie(reply, KINDS[a.kind].cookie, '', KINDS[a.kind].path, 0);
}

const TOTP_ROLES = new Set(['Owner', 'Manager', 'Accountant']);
const TOTP_SETUP_ROUTES = new Set(['/api/v1/me', '/api/v1/me/totp/setup', '/api/v1/me/totp/enable', '/api/v1/auth/logout']);

// ── Registered counter devices: an HttpOnly cookie that PIN login and manager overrides require ──
export const DEVICE_COOKIE = { name: 'did', path: '/api', maxAge: 365 * 86400 };
export async function deviceCounter(req: FastifyRequest) {
  const key = getCookie(req, DEVICE_COOKIE.name);
  if (!key) throw new AppError(401, 'DEVICE_NOT_REGISTERED', 'This device is not a registered counter');
  const { rows: [counter] } = await tx(SYSTEM, c => c.query(
    'SELECT id, business_id, code, location_id FROM counters WHERE device_key_hash = $1 AND is_active', [sha256(key)]));
  if (!counter) throw new AppError(401, 'DEVICE_NOT_REGISTERED', 'This device is not a registered counter');
  return counter as { id: string; business_id: string; code: string; location_id: string };
}

const shopIds = new Map<string, string>();
async function shopId(slug: string) {
  let id = shopIds.get(slug);
  if (!id) {
    const { rows: [b] } = await tx(SYSTEM, c => c.query('SELECT id FROM businesses WHERE slug = $1', [slug]));
    if (!b) throw notFound('Shop');
    shopIds.set(slug, id = b.id as string);
  }
  return id;
}

/** onRequest hook: resolves the shop from the URL, loads the session, checks the route's permission. */
export async function authenticate(req: FastifyRequest) {
  const shop = (req.params as { shop?: string }).shop;
  if (shop) req.shopId = await shopId(shop);
  const auth = req.routeOptions.config?.auth;
  if (!auth || auth === 'public') return; // no auth = 404 handler; real routes are checked at boot

  const kind = auth === 'customer' ? 'customer' : 'staff';
  const token = getCookie(req, KINDS[kind].cookie);
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in');
  const { rows: [s] } = await pool.query(
    `UPDATE sessions SET last_seen_at = now()
     WHERE token_hash = $1 AND kind = $2 AND revoked_at IS NULL AND expires_at > now()
       AND last_seen_at > now() - $3::interval
     RETURNING id, business_id, user_id, party_id`,
    [sha256(token), kind, KINDS[kind].idle]);
  if (!s || (req.shopId && s.business_id !== req.shopId)) throw new AppError(401, 'UNAUTHENTICATED', 'Session expired. Please sign in again.');

  if (kind === 'customer') {
    req.actor = { kind, sessionId: s.id, businessId: s.business_id, partyId: s.party_id };
    return;
  }
  const { rows: [m] } = await tx(s.business_id, c => c.query(
    `SELECT r.name, r.permissions, r.limits, u.totp_enabled_at FROM memberships m
     JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
     WHERE m.user_id = $1 AND m.status = 'active'`, [s.user_id]));
  if (!m) throw new AppError(401, 'UNAUTHENTICATED', 'Your access to this shop has ended');
  // docs/SECURITY.md §5: owners, managers and accountants must turn on 2FA before doing anything else.
  if (config.production && TOTP_ROLES.has(m.name) && !m.totp_enabled_at && !TOTP_SETUP_ROUTES.has(req.routeOptions.url ?? '')) {
    throw new AppError(403, 'TOTP_SETUP_REQUIRED', 'Turn on two-factor authentication first');
  }
  req.actor = {
    kind, sessionId: s.id, businessId: s.business_id, userId: s.user_id,
    role: m.name, permissions: new Set(m.permissions), limits: m.limits,
  };
  if (auth !== 'staff' && !req.actor.permissions.has(auth)) {
    throw new AppError(403, 'PERMISSION_DENIED', `You need the "${auth}" permission`, { permission: auth });
  }
}

export function staff(req: FastifyRequest): Staff {
  if (req.actor?.kind !== 'staff') throw new Error('route is missing staff auth');
  return req.actor;
}

export function customer(req: FastifyRequest): Customer {
  if (req.actor?.kind !== 'customer') throw new Error('route is missing customer auth');
  return req.actor;
}

/**
 * Role limits (max discount %, max refund/adjustment in paise). Above the limit the request needs a
 * one-time manager override token (X-Override-Token), consumed inside the caller's transaction.
 */
export async function checkLimit(c: Db, req: FastifyRequest, a: Staff, permission: string, value: number) {
  const limit = a.limits[permission];
  if (limit === undefined || value <= limit) return;
  const token = req.headers['x-override-token'];
  if (typeof token === 'string') {
    const { rows: [o] } = await c.query(
      `UPDATE overrides SET used_at = now(), used_by = $3
       WHERE token_hash = $1 AND permission = $2 AND used_at IS NULL AND expires_at > now() AND max_value >= $4 AND granted_by <> $3
       RETURNING granted_by`, [sha256(token), permission, a.userId, value]);
    if (o) {
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'override.used', data: { permission, value, granted_by: o.granted_by } });
      return;
    }
  }
  throw new AppError(403, 'OVERRIDE_REQUIRED', 'This needs a manager’s approval', { permission, requested: value, limit });
}
