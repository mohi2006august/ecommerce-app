import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { tx } from './db.ts';

/** An expected failure, sent to the client as RFC 9457 problem details. */
export class AppError extends Error {
  status: number;
  code: string;
  extra?: object;
  constructor(status: number, code: string, message: string, extra?: object, cause?: unknown) {
    super(message, { cause });
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const hmac = (secret: string, s: string) => createHmac('sha256', secret).update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** URL-safe slug; names with no Latin letters (e.g. Hindi) get a random one. */
export function slugify(name: string) {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 41);
  return /^[a-z0-9][a-z0-9-]{1,40}$/.test(s) ? s : `shop-${randomBytes(3).toString('hex')}`;
}

export function getCookie(req: FastifyRequest, name: string) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
}

export function setCookie(reply: FastifyReply, name: string, value: string, path: string, maxAgeSeconds: number) {
  reply.header('set-cookie',
    `${name}=${value}; Path=${path}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${config.production ? '; Secure' : ''}`);
}

// shortcut: in-memory, per process; move to Redis or the database when running more than one API instance
const hits = new Map<string, { n: number; reset: number }>();
export function rateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  const h = hits.get(key);
  if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
  else if (++h.n > max) throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.');
}

/**
 * Makes a money/stock POST safe to retry: same Idempotency-Key + same request → the first response
 * again, never a second order or adjustment.
 */
export async function idempotent<T>(req: FastifyRequest, businessId: string, actorId: string, run: () => Promise<T>): Promise<T> {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 100) {
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send a unique Idempotency-Key header (8–100 characters)');
  }
  const hash = sha256(JSON.stringify([req.method, req.url, actorId, req.body]));
  const claimed = await tx(businessId, c => c.query(
    'INSERT INTO idempotency_keys (business_id, key, request_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [businessId, key, hash]));
  if (!claimed.rowCount) {
    const { rows: [row] } = await tx(businessId, c => c.query(
      'SELECT request_hash, response FROM idempotency_keys WHERE business_id = $1 AND key = $2', [businessId, key]));
    if (row.request_hash !== hash) throw new AppError(422, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used for a different request');
    if (row.response === null) throw new AppError(409, 'REQUEST_IN_PROGRESS', 'The original request is still being processed');
    return row.response;
  }
  try {
    const result = await run();
    await tx(businessId, c => c.query(
      'UPDATE idempotency_keys SET response = $3 WHERE business_id = $1 AND key = $2', [businessId, key, JSON.stringify(result)]));
    return result;
  } catch (e) {
    await tx(businessId, c => c.query('DELETE FROM idempotency_keys WHERE business_id = $1 AND key = $2', [businessId, key]));
    throw e;
  }
}

// JSON-schema shorthands for route validation (Fastify validates with ajv).
export const S = {
  str: (min: number, max: number, pattern?: string) => ({ type: 'string', minLength: min, maxLength: max, ...(pattern && { pattern }) }),
  int: (min: number, max: number) => ({ type: 'integer', minimum: min, maximum: max }),
  uuid: { type: 'string', format: 'uuid' },
  email: { type: 'string', format: 'email', maxLength: 200 },
  obj: (properties: object, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false }),
  idParam: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
};
