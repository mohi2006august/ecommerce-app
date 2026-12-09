// Owner (admin) signup, staff login, employee invites. See docs/STAFF_AND_PERMISSIONS.md.
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { config } from '../config.ts';
import { audit, pool, SYSTEM, tx } from '../core/db.ts';
import { AppError, newToken, notFound, S, sha256, slugify } from '../core/http.ts';
import { rateLimit } from '../core/limits.ts';
import { dummyHash, endSession, hashPassword, staff, startSession, verifyPassword } from '../core/auth.ts';
import { decrypt, encrypt, toBase32, totpValid } from '../core/crypto.ts';
import { DEFAULT_ROLES } from '../core/permissions.ts';
import { emailReady } from '../core/messaging.ts';
import { seedAccounts } from '../core/posting.ts';

const password = S.str(10, 200);
const slug = S.str(2, 41, '^[a-z0-9][a-z0-9-]{1,40}$');
const INVITE_ROLES = ['Manager', 'Cashier', 'Stock', 'Accountant']; // ownership isn't handed out by invite

async function me(businessId: string, userId: string) {
  const { rows: [r] } = await tx(businessId, c => c.query(
    `SELECT u.id, u.name, u.email, u.totp_enabled_at IS NOT NULL AS totp_enabled, b.id AS business_id, b.name AS business_name,
       b.slug, r.name AS role, r.permissions
     FROM memberships m JOIN users u ON u.id = m.user_id JOIN businesses b ON b.id = m.business_id JOIN roles r ON r.id = m.role_id
     WHERE m.user_id = $1 AND m.status = 'active'`, [userId]));
  return {
    user: { id: r.id, name: r.name, email: r.email, totp_enabled: r.totp_enabled },
    business: { id: r.business_id, name: r.business_name, slug: r.slug },
    role: r.role,
    permissions: r.permissions,
  };
}

/**
 * Whether a new shop can be created here. A public server runs one shop: only its first owner signs
 * up, and everyone after that joins by invite (SIGNUP_OPEN=1 lets anyone create a shop). Local dev and
 * tests are always open.
 */
async function signupOpen() {
  if (!config.production || config.signupOpen) return true;
  return !(await tx(SYSTEM, c => c.query('SELECT EXISTS (SELECT 1 FROM businesses) AS taken'))).rows[0].taken;
}

export function identityRoutes(app: FastifyInstance, ctx: Ctx) {
  // reset_by_email: whether a reset link can actually be sent (Brevo set up, or local dev where it prints);
  // otherwise the staff app says so instead of promising an email that can't arrive.
  app.get('/api/v1/auth/signup', { config: { auth: 'public' } }, async () => ({ open: await signupOpen(), reset_by_email: !config.production || emailReady() }));

  // Creates a business with its owner, default roles, main location and chart of accounts.
  app.post('/api/v1/auth/signup', {
    config: { auth: 'public' },
    schema: {
      body: S.obj({
        business_name: S.str(2, 100), shop_slug: slug, name: S.str(1, 100), email: S.email, password,
        state_code: S.str(2, 2, '^\\d{2}$'), gstin: S.str(15, 15, '^[0-9A-Z]{15}$'),
      }, ['business_name', 'name', 'email', 'password']),
    },
  }, async (req, reply) => {
    await rateLimit(`signup:${req.ip}`, 5, 3_600_000);
    if (!(await signupOpen())) throw new AppError(403, 'SIGNUP_CLOSED', 'This shop is already set up. Ask the owner to invite you.');
    const b = req.body as {
      business_name: string; shop_slug?: string; name: string; email: string; password: string; state_code?: string; gstin?: string;
    };
    const businessId = randomUUID();
    const passwordHash = await hashPassword(b.password);
    const userId = await tx(businessId, async c => {
      const { rows: [u] } = await c.query(
        'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id', [b.name, b.email, passwordHash]);
      await c.query('INSERT INTO businesses (id, name, slug, gstin, state_code) VALUES ($1, $2, $3, $4, $5)',
        [businessId, b.business_name, b.shop_slug ?? slugify(b.business_name), b.gstin ?? null, b.state_code ?? null]);
      await c.query('INSERT INTO locations (business_id, name, state_code) VALUES ($1, $2, $3)',
        [businessId, 'Main store', b.state_code ?? null]);
      const { rows: roles } = await c.query(
        `INSERT INTO roles (business_id, name, permissions, limits)
         SELECT $1, r->>'name', ARRAY(SELECT jsonb_array_elements_text(r->'permissions')), r->'limits'
         FROM jsonb_array_elements($2::jsonb) r RETURNING id, name`,
        [businessId, JSON.stringify(DEFAULT_ROLES)]);
      await c.query('INSERT INTO memberships (business_id, user_id, role_id) VALUES ($1, $2, $3)',
        [businessId, u.id, roles.find(r => r.name === 'Owner')!.id]);
      await seedAccounts(c, businessId);
      await audit(c, { businessId, userId: u.id, action: 'business.created', entityType: 'business', entityId: businessId, ip: req.ip });
      return u.id as string;
    });
    await startSession(req, reply, 'staff', businessId, userId);
    return reply.code(201).send(await me(businessId, userId));
  });

  app.post('/api/v1/auth/login', {
    config: { auth: 'public' },
    schema: { body: S.obj({ email: S.email, password: S.str(1, 200), shop: slug }, ['email', 'password']) },
  }, async (req, reply) => {
    const b = req.body as { email: string; password: string; shop?: string };
    await rateLimit(`login-ip:${req.ip}`, 30, 900_000);
    await rateLimit(`login:${b.email.toLowerCase()}`, 10, 900_000);
    const { rows: [user] } = await pool.query('SELECT id, password_hash, totp_enabled_at FROM users WHERE lower(email) = lower($1)', [b.email]);
    const ok = await verifyPassword(b.password, user?.password_hash ?? await dummyHash);
    if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');

    const { rows: shops } = await tx(SYSTEM, c => c.query(
      `SELECT b.id, b.slug, b.name FROM memberships m JOIN businesses b ON b.id = m.business_id
       WHERE m.user_id = $1 AND m.status = 'active' ORDER BY b.name`, [user.id]));
    const pick = b.shop ? shops.filter(s => s.slug === b.shop) : shops;
    if (!pick.length) throw new AppError(403, 'NO_ACCESS', 'You have no active access to this shop');
    if (pick.length > 1) {
      throw new AppError(409, 'CHOOSE_SHOP', 'Pick which shop to sign in to', { shops: shops.map(s => ({ slug: s.slug, name: s.name })) });
    }
    const businessId = pick[0].id as string;
    if (user.totp_enabled_at) {
      // Password was right; the session starts only after the authenticator code (POST /auth/totp).
      const ticket = newToken();
      await pool.query(
        `INSERT INTO auth_tickets (kind, user_id, business_id, token_hash, expires_at) VALUES ('totp_login', $1, $2, $3, now() + interval '5 minutes')`,
        [user.id, businessId, sha256(ticket)]);
      return { totp_required: true, ticket };
    }
    await tx(businessId, c => audit(c, { businessId, userId: user.id, action: 'auth.login', ip: req.ip }));
    await startSession(req, reply, 'staff', businessId, user.id);
    return me(businessId, user.id);
  });

  app.post('/api/v1/auth/totp', {
    config: { auth: 'public' },
    schema: { body: S.obj({ ticket: S.str(20, 100), code: S.str(6, 6, '^\\d{6}$') }, ['ticket', 'code']) },
  }, async (req, reply) => {
    await rateLimit(`totp-ip:${req.ip}`, 20, 900_000);
    const b = req.body as { ticket: string; code: string };
    const { rows: [t] } = await pool.query(
      `UPDATE auth_tickets SET attempts = attempts + 1
       WHERE token_hash = $1 AND kind = 'totp_login' AND used_at IS NULL AND expires_at > now() AND attempts < 5
       RETURNING id, user_id, business_id`, [sha256(b.ticket)]);
    if (!t) throw new AppError(401, 'TICKET_INVALID', 'Sign in again');
    const { rows: [u] } = await pool.query('SELECT totp_secret_enc FROM users WHERE id = $1', [t.user_id]);
    if (!totpValid(decrypt(u.totp_secret_enc), b.code)) throw new AppError(401, 'WRONG_CODE', 'Wrong code');
    await pool.query('UPDATE auth_tickets SET used_at = now() WHERE id = $1', [t.id]);
    await tx(t.business_id, c => audit(c, { businessId: t.business_id, userId: t.user_id, action: 'auth.login', data: { totp: true }, ip: req.ip }));
    await startSession(req, reply, 'staff', t.business_id, t.user_id);
    return me(t.business_id, t.user_id);
  });

  // 2FA step 1: a new secret for the authenticator app (show otpauth_url as a QR code).
  app.post('/api/v1/me/totp/setup', { config: { auth: 'staff' } }, async req => {
    const a = staff(req);
    const secret = toBase32(randomBytes(20));
    const { rows: [u] } = await pool.query(
      'UPDATE users SET totp_secret_enc = $2 WHERE id = $1 AND totp_enabled_at IS NULL RETURNING email', [a.userId, encrypt(secret)]);
    if (!u) throw new AppError(409, 'TOTP_ALREADY_ON', 'Two-factor authentication is already on');
    return { secret, otpauth_url: `otpauth://totp/RetailOS:${encodeURIComponent(u.email)}?secret=${secret}&issuer=RetailOS` };
  });

  // 2FA step 2: prove the app works by entering a code; from now on login asks for it.
  app.post('/api/v1/me/totp/enable', {
    config: { auth: 'staff' },
    schema: { body: S.obj({ code: S.str(6, 6, '^\\d{6}$') }, ['code']) },
  }, async (req, reply) => {
    const a = staff(req);
    const { rows: [u] } = await pool.query('SELECT totp_secret_enc, totp_enabled_at FROM users WHERE id = $1', [a.userId]);
    if (!u.totp_secret_enc || u.totp_enabled_at) throw new AppError(409, 'TOTP_NOT_PENDING', 'Start two-factor setup first');
    if (!totpValid(decrypt(u.totp_secret_enc), (req.body as { code: string }).code)) throw new AppError(400, 'WRONG_CODE', 'Wrong code');
    await pool.query('UPDATE users SET totp_enabled_at = now() WHERE id = $1', [a.userId]);
    await tx(a.businessId, c => audit(c, { businessId: a.businessId, userId: a.userId, action: 'auth.totp_enabled', ip: req.ip }));
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/password/forgot', { config: { auth: 'public' }, schema: { body: S.obj({ email: S.email }, ['email']) } }, async (req, reply) => {
    const email = (req.body as { email: string }).email;
    await rateLimit(`forgot-ip:${req.ip}`, 5, 3_600_000);
    await rateLimit(`forgot:${email.toLowerCase()}`, 3, 3_600_000);
    const { rows: [u] } = await pool.query('SELECT id, email FROM users WHERE lower(email) = lower($1)', [email]);
    if (u) {
      const token = newToken();
      await pool.query(
        `INSERT INTO auth_tickets (kind, user_id, token_hash, expires_at) VALUES ('password_reset', $1, $2, now() + interval '15 minutes')`,
        [u.id, sha256(token)]);
      // A failure to send (no email service set up) goes to the log, never to the answer: the answer must
      // not reveal whether the email has an account.
      const text = [
        'Someone asked to reset the password for your staff account.',
        '',
        `If it was you, open this link within 15 minutes to choose a new password:\n${config.staffAppUrl}/reset-password#token=${token}`,
        '',
        'If it wasn’t you, ignore this email: your password stays as it is, and the link stops working on its own.',
      ].join('\n');
      await ctx.sendEmail(u.email, 'Reset your password', text).catch(err => req.log.error({ err }, 'password reset email not sent'));
    }
    return reply.code(204).send(); // same answer whether or not the email exists
  });

  app.post('/api/v1/auth/password/reset', {
    config: { auth: 'public' },
    schema: { body: S.obj({ token: S.str(20, 100), password }, ['token', 'password']) },
  }, async (req, reply) => {
    await rateLimit(`reset-ip:${req.ip}`, 10, 900_000);
    const b = req.body as { token: string; password: string };
    const hash = await hashPassword(b.password);
    const { rows: [t] } = await pool.query(
      `UPDATE auth_tickets SET used_at = now() WHERE token_hash = $1 AND kind = 'password_reset' AND used_at IS NULL AND expires_at > now()
       RETURNING user_id`, [sha256(b.token)]);
    if (!t) throw new AppError(400, 'TOKEN_INVALID', 'This reset link is invalid, used or expired');
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [t.user_id, hash]);
    await pool.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [t.user_id]);
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/logout', { config: { auth: 'staff' } }, async (req, reply) => {
    await endSession(req, reply);
    return reply.code(204).send();
  });

  app.get('/api/v1/me', { config: { auth: 'staff' } }, async req => {
    const a = staff(req);
    return me(a.businessId, a.userId);
  });

  // Employee signup step 1: the owner creates an invite link and shares it (WhatsApp, SMS, in person).
  app.post('/api/v1/staff/invites', {
    config: { auth: 'staff.manage' },
    schema: { body: S.obj({ name: S.str(1, 100), email: S.email, role: { enum: INVITE_ROLES } }, ['name', 'email', 'role']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { name: string; email: string; role: string };
    const token = newToken();
    const invite = await tx(a.businessId, async c => {
      const { rows: [role] } = await c.query('SELECT id FROM roles WHERE name = $1', [b.role]);
      const { rows: [inv] } = await c.query(
        `INSERT INTO invites (business_id, role_id, name, email, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + interval '7 days') RETURNING id, expires_at`,
        [a.businessId, role.id, b.name, b.email, sha256(token), a.userId]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'staff.invited', entityType: 'invite', entityId: inv.id, data: { email: b.email, role: b.role }, ip: req.ip });
      return inv;
    });
    // The token sits in the URL fragment, so it never reaches server or proxy logs.
    return reply.code(201).send({ invite_id: invite.id, invite_url: `${config.staffAppUrl}/accept-invite#token=${token}`, expires_at: invite.expires_at });
  });

  // Employee signup step 2: the employee opens the link and sets a password.
  app.post('/api/v1/staff/invites/accept', {
    config: { auth: 'public' },
    schema: { body: S.obj({ token: S.str(20, 100), password }, ['token', 'password']) },
  }, async (req, reply) => {
    await rateLimit(`invite-accept:${req.ip}`, 10, 900_000);
    const b = req.body as { token: string; password: string };
    const invalid = new AppError(400, 'INVITE_INVALID', 'This invite link is invalid, already used or expired');
    const { rows: [inv] } = await tx(SYSTEM, c => c.query(
      'SELECT id, business_id, role_id, name, email FROM invites WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()',
      [sha256(b.token)]));
    if (!inv) throw invalid;
    const { rows: [existing] } = await pool.query('SELECT id, password_hash FROM users WHERE lower(email) = lower($1)', [inv.email]);
    if (existing && !(await verifyPassword(b.password, existing.password_hash))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'This email already has an account. Enter its current password to join.');
    }
    const passwordHash = existing ? null : await hashPassword(b.password);
    const userId = await tx(inv.business_id, async c => {
      const claimed = await c.query('UPDATE invites SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL', [inv.id]);
      if (!claimed.rowCount) throw invalid;
      const id: string = existing?.id ?? (await c.query(
        'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id', [inv.name, inv.email, passwordHash])).rows[0].id;
      // Re-inviting a former employee reactivates them; it never demotes the owner.
      await c.query(
        `INSERT INTO memberships (business_id, user_id, role_id) VALUES ($1, $2, $3)
         ON CONFLICT (business_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id, status = 'active'
         WHERE memberships.role_id <> (SELECT id FROM roles WHERE name = 'Owner')`,
        [inv.business_id, id, inv.role_id]);
      await audit(c, { businessId: inv.business_id, userId: id, action: 'staff.joined', entityType: 'invite', entityId: inv.id, ip: req.ip });
      return id;
    });
    await startSession(req, reply, 'staff', inv.business_id, userId);
    return reply.code(201).send(await me(inv.business_id, userId));
  });

  app.get('/api/v1/staff', { config: { auth: 'staff.manage' } }, async req => {
    const a = staff(req);
    return tx(a.businessId, async c => ({
      members: (await c.query(
        `SELECT m.id, u.name, u.email, r.name AS role, m.status, m.created_at
         FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id ORDER BY m.created_at`)).rows,
      invites: (await c.query(
        `SELECT i.id, i.name, i.email, r.name AS role, i.expires_at FROM invites i JOIN roles r ON r.id = i.role_id
         WHERE i.accepted_at IS NULL AND i.expires_at > now() ORDER BY i.created_at`)).rows,
    }));
  });

  app.post('/api/v1/staff/:id/deactivate', {
    config: { auth: 'staff.manage' },
    schema: { params: S.idParam },
  }, async (req, reply) => {
    const a = staff(req);
    const { id } = req.params as { id: string };
    await tx(a.businessId, async c => {
      const { rows: [m] } = await c.query(
        'SELECT m.user_id, r.name AS role FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.id = $1 FOR UPDATE OF m', [id]);
      if (!m) throw notFound('Staff member');
      if (m.role === 'Owner') throw new AppError(409, 'CANNOT_DEACTIVATE_OWNER', 'The owner can’t be deactivated');
      await c.query(`UPDATE memberships SET status = 'deactivated' WHERE id = $1`, [id]);
      await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND business_id = $2 AND revoked_at IS NULL', [m.user_id, a.businessId]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'staff.deactivated', entityType: 'membership', entityId: id, ip: req.ip });
    });
    return reply.code(204).send();
  });
}
