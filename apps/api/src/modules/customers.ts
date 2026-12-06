// Storefront customer signup/login by phone OTP. A verified phone becomes (or links to) a party.
import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { config } from '../config.ts';
import { tx } from '../core/db.ts';
import { AppError, hmac, rateLimit, S, safeEqual } from '../core/http.ts';
import { customer, endSession, startSession } from '../core/auth.ts';

const phone = S.str(10, 13, '^(\\+91)?[6-9]\\d{9}$'); // Indian mobile numbers
const normalise = (p: string) => `+91${p.slice(-10)}`;
const codeHash = (phone: string, code: string) => hmac(config.sessionSecret, `${phone}:${code}`);

export async function devOtpSender(phone: string, code: string) {
  // shortcut: no SMS provider yet; plug one in here before going live
  if (config.production) throw new AppError(503, 'SMS_UNAVAILABLE', 'SMS sending is not configured');
  console.log(`[dev] OTP for ${phone}: ${code}`);
}

export function customerRoutes(app: FastifyInstance, ctx: Ctx) {
  app.post('/store/v1/:shop/auth/otp/request', {
    config: { auth: 'public' },
    schema: { body: S.obj({ phone }, ['phone']) },
  }, async (req, reply) => {
    const shopId = req.shopId!;
    const p = normalise((req.body as { phone: string }).phone);
    rateLimit(`otp:${shopId}:${p}`, 3, 600_000);
    rateLimit(`otp-ip:${req.ip}`, 10, 600_000);
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await tx(shopId, c => c.query(
      `INSERT INTO otp_codes (business_id, phone, code_hash, expires_at) VALUES ($1, $2, $3, now() + interval '5 minutes')`,
      [shopId, p, codeHash(p, code)]));
    await ctx.sendOtp(p, code);
    return reply.code(204).send();
  });

  app.post('/store/v1/:shop/auth/otp/verify', {
    config: { auth: 'public' },
    schema: { body: S.obj({ phone, code: S.str(6, 6, '^\\d{6}$'), name: S.str(1, 100) }, ['phone', 'code']) },
  }, async (req, reply) => {
    const shopId = req.shopId!;
    const b = req.body as { phone: string; code: string; name?: string };
    const p = normalise(b.phone);
    rateLimit(`otp-verify-ip:${req.ip}`, 30, 600_000);
    const party = await tx(shopId, async c => {
      const { rows: [otp] } = await c.query(
        `SELECT id, code_hash, attempts FROM otp_codes
         WHERE phone = $1 AND consumed_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [p]);
      if (!otp || otp.attempts >= 5) return null;
      if (!safeEqual(otp.code_hash, codeHash(p, b.code))) {
        await c.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1', [otp.id]); // committed: we return, not throw
        return null;
      }
      await c.query('UPDATE otp_codes SET consumed_at = now() WHERE id = $1', [otp.id]);
      const { rows: [row] } = await c.query(
        `INSERT INTO parties (business_id, type, name, phone, phone_verified_at) VALUES ($1, 'customer', $2, $3, now())
         ON CONFLICT (business_id, phone) WHERE phone IS NOT NULL
         DO UPDATE SET phone_verified_at = now(), name = CASE WHEN parties.name = '' THEN EXCLUDED.name ELSE parties.name END
         RETURNING id, name, phone`, [shopId, b.name ?? '', p]);
      return row;
    });
    if (!party) throw new AppError(400, 'OTP_INVALID', 'Wrong or expired code');
    await startSession(req, reply, 'customer', shopId, party.id);
    return { customer: party };
  });

  app.get('/store/v1/:shop/me', { config: { auth: 'customer' } }, async req => {
    const cust = customer(req);
    const { rows: [row] } = await tx(cust.businessId, c => c.query('SELECT id, name, phone FROM parties WHERE id = $1', [cust.partyId]));
    return { customer: row };
  });

  app.post('/store/v1/:shop/auth/logout', { config: { auth: 'customer' } }, async (req, reply) => {
    await endSession(req, reply);
    return reply.code(204).send();
  });
}
