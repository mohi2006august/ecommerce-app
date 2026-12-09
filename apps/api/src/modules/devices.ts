// Counters, registered devices, cashier PIN switching and manager overrides (docs/STAFF_AND_PERMISSIONS.md §2, §5).
import type { FastifyInstance } from 'fastify';
import { audit, tx, type Db } from '../core/db.ts';
import { AppError, newToken, notFound, S, setCookie, sha256 } from '../core/http.ts';
import { rateLimit } from '../core/limits.ts';
import { DEVICE_COOKIE, deviceCounter, hashPassword, staff, startSession, verifyPassword } from '../core/auth.ts';

const pin = S.str(4, 6, '^\\d{4,6}$');

/** Checks a staff PIN on this business's membership; 5 wrong tries lock it until a manager resets it. */
async function checkPin(c: Db, userId: string, given: string) {
  const { rows: [m] } = await c.query(
    `SELECT m.id, m.pin_hash, m.pin_failures, r.name AS role, r.permissions, r.limits
     FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.user_id = $1 AND m.status = 'active' FOR UPDATE OF m`, [userId]);
  if (!m?.pin_hash) return { error: new AppError(401, 'PIN_NOT_SET', 'No PIN is set for this person') };
  if (m.pin_failures >= 5) return { error: new AppError(403, 'PIN_LOCKED', 'Too many wrong PINs. Ask a manager to reset it.') };
  if (!(await verifyPassword(given, m.pin_hash))) {
    await c.query('UPDATE memberships SET pin_failures = pin_failures + 1 WHERE id = $1', [m.id]); // committed: we return, not throw
    return { error: new AppError(401, 'WRONG_PIN', 'Wrong PIN') };
  }
  await c.query('UPDATE memberships SET pin_failures = 0 WHERE id = $1', [m.id]);
  return { member: m as { role: string; permissions: string[]; limits: Record<string, number> } };
}

export function deviceRoutes(app: FastifyInstance) {
  app.post('/api/v1/counters', {
    config: { auth: 'devices.manage' },
    schema: { body: S.obj({ name: S.str(1, 50), code: S.str(1, 4, '^[A-Z0-9]{1,4}$') }, ['name', 'code']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { name: string; code: string };
    if (b.code === 'WEB' || b.code === 'CN') throw new AppError(400, 'VALIDATION_FAILED', 'WEB and CN are reserved codes');
    const counter = await tx(a.businessId, async c => {
      const { rows: [row] } = await c.query(
        `INSERT INTO counters (business_id, location_id, name, code) SELECT $1, id, $2, $3 FROM locations ORDER BY created_at LIMIT 1
         RETURNING id, name, code, is_active`, [a.businessId, b.name, b.code]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'counter.created', entityType: 'counter', entityId: row.id });
      return row;
    });
    return reply.code(201).send(counter);
  });

  app.get('/api/v1/counters', { config: { auth: 'staff' } }, async req => {
    const a = staff(req);
    return { counters: (await tx(a.businessId, c => c.query(
      `SELECT c.id, c.name, c.code, c.is_active, c.device_key_hash IS NOT NULL AS device_registered,
         (SELECT id FROM cash_sessions s WHERE s.counter_id = c.id AND s.status = 'open') AS open_session_id
       FROM counters c ORDER BY c.code`))).rows };
  });

  // Run from the billing PC's browser by a manager: that browser becomes the counter's device.
  app.post('/api/v1/counters/:id/register-device', { config: { auth: 'devices.manage' }, schema: { params: S.idParam } }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id, key = newToken();
    await tx(a.businessId, async c => {
      const r = await c.query('UPDATE counters SET device_key_hash = $2 WHERE id = $1 AND is_active', [id, sha256(key)]);
      if (!r.rowCount) throw notFound('Counter');
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'device.registered', entityType: 'counter', entityId: id, ip: req.ip });
    });
    setCookie(reply, DEVICE_COOKIE.name, key, DEVICE_COOKIE.path, DEVICE_COOKIE.maxAge);
    return reply.code(204).send();
  });

  app.post('/api/v1/counters/:id/revoke-device', { config: { auth: 'devices.manage' }, schema: { params: S.idParam } }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    await tx(a.businessId, async c => {
      if (!(await c.query('UPDATE counters SET device_key_hash = NULL WHERE id = $1', [id])).rowCount) throw notFound('Counter');
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'device.revoked', entityType: 'counter', entityId: id });
    });
    return reply.code(204).send();
  });

  // What a registered counter shows on its lock screen: who can switch in with a PIN.
  app.get('/api/v1/device', { config: { auth: 'public' } }, async req => {
    const counter = await deviceCounter(req);
    const { rows } = await tx(counter.business_id, c => c.query(
      `SELECT u.id AS user_id, u.name FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.status = 'active' AND m.pin_hash IS NOT NULL ORDER BY u.name`));
    return { counter: { id: counter.id, code: counter.code }, staff: rows };
  });

  app.post('/api/v1/me/pin', { config: { auth: 'staff' }, schema: { body: S.obj({ pin }, ['pin']) } }, async (req, reply) => {
    const a = staff(req);
    const hash = await hashPassword((req.body as { pin: string }).pin);
    await tx(a.businessId, c => c.query('UPDATE memberships SET pin_hash = $2, pin_failures = 0 WHERE user_id = $1', [a.userId, hash]));
    return reply.code(204).send();
  });

  // Cashier quick switch on a registered counter.
  app.post('/api/v1/auth/pin', { config: { auth: 'public' }, schema: { body: S.obj({ user_id: S.uuid, pin }, ['user_id', 'pin']) } }, async (req, reply) => {
    const counter = await deviceCounter(req);
    await rateLimit(`pin:${counter.id}`, 30, 900_000);
    const b = req.body as { user_id: string; pin: string };
    const r = await tx(counter.business_id, async c => {
      const res = await checkPin(c, b.user_id, b.pin);
      if (res.member) await audit(c, { businessId: counter.business_id, userId: b.user_id, action: 'auth.pin_login', entityType: 'counter', entityId: counter.id, ip: req.ip });
      return res;
    });
    if (r.error) throw r.error;
    await startSession(req, reply, 'staff', counter.business_id, b.user_id);
    return { user_id: b.user_id, role: r.member!.role };
  });

  // Manager approves one over-limit action on the cashier's screen. The token works once, for 2 minutes.
  app.post('/api/v1/auth/override', {
    config: { auth: 'public' },
    schema: { body: S.obj({ user_id: S.uuid, pin, permission: { enum: ['sales.discount', 'returns.refund_cash', 'stock.adjust'] }, max_value: { type: 'number', minimum: 0 } }, ['user_id', 'pin', 'permission', 'max_value']) },
  }, async (req, reply) => {
    const counter = await deviceCounter(req);
    await rateLimit(`pin:${counter.id}`, 30, 900_000);
    const b = req.body as { user_id: string; pin: string; permission: string; max_value: number };
    const token = newToken();
    const r = await tx(counter.business_id, async c => {
      const res = await checkPin(c, b.user_id, b.pin);
      if (!res.member) return res;
      const limit = res.member.limits[b.permission];
      if (!res.member.permissions.includes(b.permission) || (limit !== undefined && limit < b.max_value)) {
        return { error: new AppError(403, 'CANNOT_APPROVE', 'This person can’t approve that amount') };
      }
      const { rows: [o] } = await c.query(
        `INSERT INTO overrides (business_id, granted_by, permission, max_value, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + interval '2 minutes') RETURNING id, expires_at`,
        [counter.business_id, b.user_id, b.permission, b.max_value, sha256(token)]);
      await audit(c, { businessId: counter.business_id, userId: b.user_id, action: 'override.granted', entityType: 'override', entityId: o.id, data: { permission: b.permission, max_value: b.max_value } });
      return { expiresAt: o.expires_at };
    });
    if ('error' in r && r.error) throw r.error;
    return reply.code(201).send({ override_token: token, expires_at: (r as { expiresAt: string }).expiresAt });
  });
}
